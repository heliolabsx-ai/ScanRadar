import os, json, asyncio, datetime as dt, logging
from concurrent.futures import ProcessPoolExecutor
import redis.asyncio as aioredis, psycopg
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException, Response

import replay as rp
import history as hs
import alerts as al
import patterns as pt
import live_patterns as lp
import desk
import live_desk as ld
import live_trades as lt
import trades as tr
import alarms as alm
import inside_open as iop
import practice as prc
import watchlist as wl
import watch as wt
import screens as sc
from core.patterns import detector_hash
from core import sessions
from core.notify import telegram

logging.basicConfig(level=logging.INFO)
app = FastAPI(title="ScanRadar API")
R = aioredis.from_url(os.environ["REDIS_URL"], decode_responses=True)
DB = os.environ["DATABASE_URL"]
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
_background: set = set()
_prep_pool = ProcessPoolExecutor(max_workers=1)      # keeps 2–4 min of pandas out of the API's GIL
_live_pool = ProcessPoolExecutor(max_workers=1)      # the live pattern loop never waits behind a day preparation
_today_locks: dict = {}
_tl_mem: dict = {}                                    # day -> (expires_at, timeline); parsed once per process


def connect():
    return psycopg.connect(DB)


def _today() -> dt.date:
    return dt.datetime.now(IST).date()


def _odds_or_empty(con, day: dt.date, upto: dt.datetime | None = None) -> dict | None:
    """Trade rows of the day (cut at `upto`) by ref for the odds join; None when they cannot be read (rows then go out without odds/trade)."""
    try:
        return tr.odds_by_ref(con, day, upto)
    except Exception:  # noqa: BLE001
        con.rollback()
        logging.getLogger("api").exception("odds join for %s failed", day)
        return None


TRADES_DONE_TTL = 400 * 86400        # tradesdone:{day}: the day's trade rows are backfilled; missing = /api/alarms prepares the day again


@app.on_event("startup")
async def _clear_stale_prep():
    """A preparation does not survive a restart, but its prep:{day} key would: the board would say "preparing" with
    nothing running and the next preparation of that day would wait for the key to expire."""
    try:
        async for key in R.scan_iter("prep:*"):
            await R.delete(key)
    except Exception:  # noqa: BLE001
        logging.getLogger("api").exception("clearing stale prep keys failed")


@app.on_event("startup")
async def _start_live_patterns():
    if os.environ.get("PATTERNS_LIVE", "1") != "0":
        _background.add(asyncio.create_task(lp.run(connect, _live_pool, telegram)))
    _background.add(asyncio.create_task(lt.run(connect, telegram, _prepare_day)))     # trades, deferred Telegram, then the desk


@app.get("/api/health")
async def health():
    return {"ingest": await R.get("ingest:status"), "ws": await R.get("ingest:ws"), "live_ts": await R.get("live:ts")}


@app.get("/api/scan")
async def scan():
    raw = await R.get("scan:latest")
    if not raw:
        raise HTTPException(404, "no scan yet (market closed or ingest not ready)")
    snap = json.loads(raw)
    try:
        age = (dt.datetime.now(IST) - dt.datetime.fromisoformat(snap["ts"])).total_seconds()
    except (KeyError, ValueError):
        age = 0
    snap["stale"] = age > 300
    return snap


@app.get("/api/days")
async def days():
    def q():
        with connect() as con, con.cursor() as cur:
            ds = [d.isoformat() for d in sessions.stored_days(con, now=dt.datetime.now(IST))]   # a date with a stray candle is no session
            cur.execute("SELECT min(expiry) FROM instruments")
            ex = cur.fetchone()[0]
        return ds, ex
    ds, ex = await asyncio.get_running_loop().run_in_executor(None, q)
    live_ts = await R.get("live:ts")
    fresh = False
    if live_ts:
        try:
            fresh = (dt.datetime.now(IST) - dt.datetime.fromisoformat(live_ts)).total_seconds() < 300
        except ValueError:
            fresh = False
    live = (await R.get("ingest:ws")) == "connected" and fresh
    return {"days": ds, "latest": ds[0] if ds else None, "live": live, "expiry": ex.isoformat() if ex else None, "ingest": await R.get("ingest:status")}


@app.get("/api/instruments")
async def instruments():
    def q():
        with connect() as con, con.cursor() as cur:
            cur.execute("SELECT symbol, lot_size, sector, expiry FROM instruments ORDER BY symbol")
            return [{"symbol": s, "lot_size": lot, "sector": sec, "expiry": ex.isoformat() if ex else None}
                    for s, lot, sec, ex in cur.fetchall()]
    return await asyncio.get_running_loop().run_in_executor(None, q)


async def _timeline(day: dt.date):
    hit = _tl_mem.get(day)
    if hit and hit[0] > dt.datetime.now(IST):
        return hit[1]
    key = f"tl:{day}"
    raw = await R.get(key)
    if raw:
        tl = await asyncio.get_running_loop().run_in_executor(None, json.loads, raw)
        _remember_tl(day, tl)
        return tl

    def q():
        with connect() as con:
            return hs.rank_timeline(con, day)
    tl = await asyncio.get_running_loop().run_in_executor(None, q)
    if tl:
        complete = max(tl) >= "15:30"
        await R.set(key, json.dumps(tl), ex=86400 if complete and day < _today() else 60)
        _remember_tl(day, tl)
    return tl


def _remember_tl(day: dt.date, tl) -> None:
    ttl = 86400 if day < _today() else 60
    _tl_mem[day] = (dt.datetime.now(IST) + dt.timedelta(seconds=ttl), tl)
    while len(_tl_mem) > 8:                             # ~3 MB each; keep the recent handful
        _tl_mem.pop(next(iter(_tl_mem)))


def _prepare_day(day: dt.date) -> None:
    """Background: replay alerts + outcomes (settled days) and the per-minute ranking
    history. Triggered once per day by the first replay/alerts request."""
    now = dt.datetime.now(IST)
    if not rp.day_is_settled(day, now):
        return                                        # a live day is never prepared or pre-warmed
    with connect() as con:
        scans = al.scan_files()
        if al.replay_needed(con, day, scans) or al.outcomes_needed(con, day):
            frames = rp.load_day(con, day)
            refs = rp.load_refs(con, day)
            al.ensure_replay_alerts(con, day, frames, refs, scans, now)
            al.ensure_outcomes(con, day, frames, refs, scans, now)
        if pt.patterns_needed(con, day, detector_hash()):
            rows = pt.patterns_for_day(con, day)
            with con.cursor() as cur:
                pt.upsert_patterns(cur, day, rows, "replay", detector_hash())
            con.commit()
        import redis as _redis
        _redis.from_url(os.environ["REDIS_URL"], decode_responses=True).set(f"patdone:{day}:{detector_hash()}", "1", ex=30 * 86400)
        try:                                          # idempotent: stored refs are skipped, only open rows get settled
            tr.backfill_day(con, day, tr.get_settings(con))
            _redis.from_url(os.environ["REDIS_URL"], decode_responses=True).set(f"tradesdone:{day}", "1", ex=TRADES_DONE_TTL)
        except Exception:  # noqa: BLE001
            con.rollback()
            logging.getLogger("api").exception("trades backfill %s failed", day)
            try:                                      # not on every view of the day: the board asks again in an hour
                _redis.from_url(os.environ["REDIS_URL"], decode_responses=True).set(f"tradesdone:{day}", "failed", ex=3600)
            except Exception:  # noqa: BLE001
                pass
        if hs.rank_timeline(con, day) is None:
            hs.build_timeline(connect, day)
        # warm the frames a viewer lands on: the close and every half hour
        import redis as _redis
        r = _redis.from_url(os.environ["REDIS_URL"], decode_responses=True)
        for hhmm in ("15:30", "09:45", "10:00", "10:30", "11:00", "11:30", "12:00", "12:30", "13:00", "13:30", "14:00", "14:30", "15:00"):
            key = f"replay:{day}:{hhmm}"
            if not r.exists(key):
                try:
                    snap = rp.snapshot_at(con, day, dt.datetime.combine(day, dt.time.fromisoformat(hhmm), IST))
                    r.set(key, json.dumps(snap, default=float), ex=7 * 86400)
                except rp.ReplayError:
                    pass


async def _kick_prepare(day: dt.date) -> None:
    key = f"prep:{day}"
    if not await R.set(key, "1", ex=900, nx=True):
        return
    loop = asyncio.get_running_loop()
    task = loop.run_in_executor(_prep_pool, _prepare_day, day)
    _background.add(task)

    def done(t):
        _background.discard(t)
        try:
            t.result()
        except Exception:  # noqa: BLE001
            logging.getLogger("api").exception("prepare_day %s failed", day)
        asyncio.ensure_future(R.delete(key))
    task.add_done_callback(done)


@app.get("/api/replay")
async def replay_at(day: str, at: str):
    try:
        d, at_dt = rp.parse_replay_args(day, at)
    except rp.ReplayError as e:
        raise HTTPException(e.status_code, e.detail)
    now = dt.datetime.now(IST)
    try:
        rp.assert_not_future(at_dt, now)
    except rp.ReplayError as e:
        raise HTTPException(e.status_code, e.detail)
    at = at_dt.strftime("%H:%M")
    loop = asyncio.get_running_loop()
    key = f"replay:{d}:{at}"
    raw = await R.get(key)
    if raw:
        snap = json.loads(raw)
    else:
        def compute():
            with connect() as con:
                return rp.snapshot_at(con, d, at_dt)
        try:
            snap = await loop.run_in_executor(None, compute)
        except rp.ReplayError as e:
            raise HTTPException(e.status_code, e.detail)
        ttl = rp.cache_ttl(d, at_dt, now)
        if ttl:
            await R.set(key, json.dumps(snap, default=float), ex=ttl)

    tl = await _timeline(d)
    if tl:
        for a in snap["bulls"] + snap["bears"]:
            a["top3_since"], a["rank_30m_ago"] = hs.stability(tl, at, a["symbol"])
    elif rp.day_is_settled(d, now):
        await _kick_prepare(d)
    return snap


@app.get("/api/candles/{symbol}")
async def candles(symbol: str, day: str | None = None, tf: str | None = None, days: int = 250):
    sym = symbol.upper()
    loop = asyncio.get_running_loop()
    if tf == "1d":
        def q_daily():
            with connect() as con, con.cursor() as cur:
                cur.execute("SELECT day,open,high,low,close,volume,oi FROM candles_1d WHERE symbol=%s ORDER BY day DESC LIMIT %s", (sym, days))
                rows = cur.fetchall()[::-1]
            return {"symbol": sym, "tf": "1d", "bars": [{"day": r[0].isoformat(), "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5], "oi": r[6]} for r in rows]}
        return await loop.run_in_executor(None, q_daily)
    try:
        d = dt.date.fromisoformat(day) if day else _today()
    except ValueError:
        raise HTTPException(400, "day must be YYYY-MM-DD")
    start = dt.datetime.combine(d, dt.time(9, 15), IST)

    def q():
        with connect() as con, con.cursor() as cur:
            cur.execute("SELECT ts,open,high,low,close,volume,oi,delta FROM candles_1m WHERE symbol=%s AND ts>=%s AND ts<%s ORDER BY ts",
                        (sym, start, start + dt.timedelta(hours=7)))
            rows = [{"ts": r[0].astimezone(IST).isoformat(), "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5], "oi": r[6], "d": r[7]} for r in cur.fetchall()]
            cur.execute("SELECT prev_close, prev_high, prev_low, prev_oi, avg_vol_1m FROM daily_ref WHERE day=%s AND symbol=%s", (d, sym))
            r = cur.fetchone()
        ref = {"prev_close": r[0], "prev_high": r[1], "prev_low": r[2], "prev_oi": r[3], "avg_vol_1m": r[4]} if r else {}
        return rows, ref
    rows, ref = await loop.run_in_executor(None, q)
    if d == _today():
        live_ref = await R.hgetall(f"ref:{sym}")
        if live_ref:
            ref = {k: (float(v) if k != "sector" else v) for k, v in live_ref.items()}
    return {"symbol": sym, "day": d.isoformat(), "ref": ref, "candles": rows, "delta_available": any(c["d"] for c in rows)}


@app.get("/api/alerts")
async def alerts(limit: int = 100, day: str | None = None, symbol: str | None = None, days: int = 20, before: str | None = None):
    loop = asyncio.get_running_loop()
    if symbol:                                                  # one stock's alerts over the `days` sessions before `before` (the stock panel's history)
        sym, n = symbol.upper(), max(1, min(days, 60))
        try:
            b = dt.date.fromisoformat(before) if before else None
        except ValueError:
            raise HTTPException(400, "before must be YYYY-MM-DD")
        def q_hist():
            with connect() as con:
                return {"symbol": sym, "days": n, "before": (b or _today()).isoformat(), "alerts": al.symbol_history(con, sym, n, before=b)}
        return await loop.run_in_executor(None, q_hist)
    if day is None:
        def q_recent():
            with connect() as con:
                rows = al.recent_alerts(con, limit)
                by_ref = _odds_or_empty(con, _today())             # today's trade rows; older alerts get odds None
                return rows if by_ref is None else tr.attach(by_ref, rows, "alert")
        return await loop.run_in_executor(None, q_recent)
    try:
        d = dt.date.fromisoformat(day)
    except ValueError:
        raise HTTPException(400, "day must be YYYY-MM-DD")
    def check():
        with connect() as con:
            now = dt.datetime.now(IST)
            need = rp.day_is_settled(d, now) and (al.replay_needed(con, d, al.scan_files()) or al.outcomes_needed(con, d))
            rows = al.alerts_for_day(con, d)
            by_ref = _odds_or_empty(con, d)
            return need, (rows if by_ref is None else tr.attach(by_ref, rows, "alert"))
    need, rows = await loop.run_in_executor(None, check)
    if need:
        await _kick_prepare(d)
    return {"day": d.isoformat(), "pending": bool(need), "alerts": rows}


@app.get("/api/patterns")
async def patterns(day: str, at: str):
    try:
        d, at_dt = rp.parse_replay_args(day, at)
        now = dt.datetime.now(IST)
        rp.assert_not_future(at_dt, now)
    except rp.ReplayError as e:
        raise HTTPException(e.status_code, e.detail)
    at = at_dt.strftime("%H:%M")
    loop = asyncio.get_running_loop()
    settled = rp.day_is_settled(d, now)
    if settled:
        done = await R.exists(f"patdone:{d}:{detector_hash()}")
        def q():
            with connect() as con:
                return (pt.patterns_needed(con, d, detector_hash()) if not done else False), pt.rows_at(pt.stored_rows(con, d), at_dt), _odds_or_empty(con, d, at_dt)
        need, rows, by_ref = await loop.run_in_executor(None, q)
        rows = pt.to_json_rows(rows)
        if need:
            await _kick_prepare(d)
    else:
        need = False
        latest = await R.get("patterns:today:latest")
        latest = json.loads(latest) if latest else None
        if latest and latest.get("at") == at:
            rows = latest["rows"]                      # the live loop computed this minute already
        else:
            key = f"patterns:today:{at}"
            raw = await R.get(key)
            if raw:
                rows = json.loads(raw)
            else:
                lock = _today_locks.setdefault(at, asyncio.Lock())
                async with lock:                           # coalesce slider steps on the same minute
                    raw = await R.get(key)
                    if raw:
                        rows = json.loads(raw)
                    else:
                        rows = await loop.run_in_executor(_live_pool, pt.today_rows_json, at_dt.isoformat())
                        await R.set(key, json.dumps(rows), ex=60)

        def q_odds():
            with connect() as con:
                return _odds_or_empty(con, d, at_dt)
        by_ref = await loop.run_in_executor(None, q_odds)
    try:
        st = await _pattern_stats_cached()
    except Exception:  # noqa: BLE001
        st = {}
    rows = pt.with_confidence(rows, st)
    if by_ref is not None:
        rows = tr.attach(by_ref, rows, "pattern")
    counts = {k: sum(1 for r in rows if r["state"] == k) for k in ("forming", "retest", "triggered", "failed")}
    return {"day": d.isoformat(), "at": at, "pending": bool(need), "rows": rows, "counts": counts}


_pstats: dict = {}


async def _pattern_stats_cached(days: int = 42) -> dict:
    """Per-kind record used for row confidence; refreshed every 10 minutes."""
    now = dt.datetime.now(IST)
    if _pstats.get("until") and _pstats["until"] > now:
        return _pstats["value"]

    def q():
        with connect() as con:
            return pt.stats(con, days)
    value = await asyncio.get_running_loop().run_in_executor(None, q)
    _pstats.update(until=now + dt.timedelta(minutes=10), value=value)
    return value


@app.get("/api/pattern-stats")
async def pattern_stats(days: int = 20):
    def q():
        with connect() as con:
            return pt.stats(con, days)
    return await asyncio.get_running_loop().run_in_executor(None, q)


@app.get("/api/scan-stats")
async def scan_stats(days: int = 20):
    def q():
        with connect() as con:
            return al.scan_stats(con, days)
    return await asyncio.get_running_loop().run_in_executor(None, q)


# ---------- Screens (daily-timeframe filters) ----------
@app.get("/api/screens")
async def screens_list():
    """Daily screens first, then the rule scans (selecting a scan keeps the stocks it fired on by the as-of minute)."""
    screens = [{"name": s["name"], "description": s.get("description", ""), "rules": len(s["rules"]), "kind": "screen"} for s, _ in sc.screen_files()]
    names = {x["name"] for x in screens}
    scans = [{"name": s["name"], "description": s.get("note", ""), "rules": len(s["rules"]), "kind": "scan", "side": s.get("side")}
             for s, _ in al.scan_files() if s["name"] not in names]
    return screens + scans


@app.get("/api/screen/{name}")
async def screen_at(name: str, day: str | None = None, at: str | None = None):
    found = next(((s, h) for s, h in sc.screen_files() if s["name"] == name), None)
    scan = None if found else next((s for s, _ in al.scan_files() if s["name"] == name), None)
    if not found and not scan:
        raise HTTPException(404, f"no screen or scan named {name}")
    screen, h = found or (scan, "scan")
    now = dt.datetime.now(IST)
    if day:
        try:
            d, at_dt = rp.parse_replay_args(day, at or "15:30")
        except rp.ReplayError as e:
            raise HTTPException(400, str(e))
    else:
        d, at_dt = now.date(), now
    live = d == now.date() and (not at or at_dt >= now - dt.timedelta(minutes=2))
    minute = (now if live else at_dt).astimezone(IST).replace(second=0, microsecond=0)
    if live:
        last = await R.get("live:ts")                      # after the close the screen is as of the last live minute
        if last:
            minute = min(minute, dt.datetime.fromisoformat(last).astimezone(IST).replace(second=0, microsecond=0) + dt.timedelta(minutes=1))
    if scan:                                               # a rule scan: the stocks it fired on so far that day
        def qs():
            with connect() as con:
                return sc.fired(con, name, d, minute)
        syms = await asyncio.get_running_loop().run_in_executor(None, qs)
        return {"name": name, "day": d.isoformat(), "at": f"fired by {minute.strftime('%H:%M')}", "basis": "scan", "side": scan.get("side"),
                "symbols": syms, "n": len(syms), "description": scan.get("note", "")}
    eod = sc.basis(screen) == "eod"
    key = f"screen:{name}:{h}:{d}:{'eod' if eod else minute.strftime('%H:%M')}"
    cached = await R.get(key)
    if cached:
        return json.loads(cached)

    def q():
        with connect() as con:
            return sc.passing(con, screen, d, minute), sc.as_of_label(con, screen, d, minute)
    syms, label = await asyncio.get_running_loop().run_in_executor(None, q)
    res = {"name": name, "day": d.isoformat(), "at": label, "basis": sc.basis(screen), "symbols": syms, "n": len(syms), "description": screen.get("description", "")}
    await R.set(key, json.dumps(res), ex=(7 * 86400 if eod or not live else 60))
    return res


# ---------- Watch board ----------
@app.get("/api/watch")
async def watch(symbols: str, day: str | None = None, at: str | None = None):
    syms = [s.strip().upper() for s in symbols.split(",") if s.strip()][:wt.MAX_SYMBOLS]
    if not syms:
        raise HTTPException(400, "symbols is empty")
    now = dt.datetime.now(IST)
    if day:
        try:
            d, at_dt = rp.parse_replay_args(day, at or "15:30")
        except rp.ReplayError as e:
            raise HTTPException(400, str(e))
    else:
        d, at_dt = now.date(), now
    live = d == now.date() and (not at or at_dt >= now - dt.timedelta(minutes=2))
    if live:
        snap = json.loads(await R.get("scan:latest") or "null")
        at_dt = now
    else:
        snap = None

    def q():
        nonlocal snap
        with connect() as con:
            if snap is None:
                try:
                    snap = rp.snapshot_at(con, d, at_dt)
                except rp.ReplayError:
                    snap = None
            return wt.watch_rows(con, d, at_dt, syms, snap)
    rows = await asyncio.get_running_loop().run_in_executor(None, q)
    last = max((r["last_ts"] for r in rows.values()), default=None)
    shown = last[11:16] if live and last else at_dt.astimezone(IST).strftime("%H:%M")     # after the close the board is as of the last candle
    return {"day": d.isoformat(), "at": shown, "live": live, "rows": json.loads(json.dumps(rows, default=float))}


# ---------- Desk (Claude) ----------
def _desk_status(day: dt.date, spend: float) -> dict:
    return {"enabled": desk.enabled(), "model": desk.MODEL, "budget": desk.BUDGET_INR, "spend": round(spend, 2),
            "min_score": desk.MIN_SCORE, "blind_to": desk.BLIND_TO}


@app.get("/api/desk")
async def desk_day(day: str, at: str | None = None):
    try:
        d = dt.date.fromisoformat(day)
    except ValueError:
        raise HTTPException(400, "day must be YYYY-MM-DD")
    at_iso = None
    if at:
        try:
            at_iso = dt.datetime.combine(d, dt.time.fromisoformat(at), IST).isoformat()
        except ValueError:
            raise HTTPException(400, "at must be HH:MM")

    def q():
        with connect() as con, con.cursor() as cur:
            return desk.rows_for_day(cur, d)
    rows = await asyncio.get_running_loop().run_in_executor(None, q)
    view = desk.day_view(rows, at_iso)
    spend = view["spend"]
    if d == _today():
        try:
            spend = max(spend, float(await R.get(desk.spend_key(d)) or 0))
        except (TypeError, ValueError):
            pass
    return {"day": day, "at": at, **_desk_status(d, spend), **view, "spend": round(spend, 2)}


@app.post("/api/desk/ask")
async def desk_ask(body: dict):
    q = (body.get("q") or "").strip()
    if not q or len(q) > 400:
        raise HTTPException(400, "q must be 1-400 characters")
    if not desk.enabled():
        raise HTTPException(503, "desk off (no API key)")
    day = body.get("day") or str(_today())
    at = body.get("at") or dt.datetime.now(IST).strftime("%H:%M")
    try:
        d, at_dt = rp.parse_replay_args(day, at)
    except rp.ReplayError as e:
        raise HTTPException(400, str(e))
    now = dt.datetime.now(IST)

    def work():
        with connect() as con:
            snap = None
            if d == now.date() and at_dt >= now - dt.timedelta(minutes=2):
                import redis as _redis
                snap = json.loads(_redis.from_url(os.environ["REDIS_URL"], decode_responses=True).get("scan:latest") or "null")
            if snap is None:
                try:
                    snap = rp.snapshot_at(con, d, at_dt)
                except rp.ReplayError:
                    snap = None
            stored = pt.stored_rows(con, d)
            prow = pt.to_json_rows([{k: v for k, v in r.items() if k in ("symbol", "kind", "side", "state", "score", "entry", "stop", "target", "rr", "triggered_at", "formed_at")}
                                    for r in pt.rows_at(stored, at_dt)])
            als = [a for a in al.alerts_for_day(con, d) if a["ts"] <= at_dt.isoformat()]
            with con.cursor() as cur:
                rows = desk.rows_for_day(cur, d, at_dt)
                ctx = {"question": q, "day": day, "as_of": at, "ranking_top": {s: [desk.rank_row(snap, a["symbol"]) for a in (snap or {}).get(s, [])[:10]] for s in ("bulls", "bears")} if snap else None,
                       "breadth": {"bulls": (snap or {}).get("n_bull"), "bears": (snap or {}).get("n_bear")} if snap else None,
                       "sectors": (snap or {}).get("sectors"), "patterns": prow[:40], "rule_alerts": [{k: a[k] for k in ("ts", "scan", "symbol", "price", "side", "outcome")} for a in als[:40]],
                       "desk_verdicts": [{"symbol": r["symbol"], "at": r["ts"][11:16], "call": r["output"]["call"], "confidence": r["output"]["confidence"]} for r in rows if r["kind"] == "verdict" and r.get("output")],
                       "blind_to": desk.BLIND_TO}
                rec = desk.run_job(cur, ld.desk_redis(), day=d, kind="ask", ts=at_dt, ref=f"ask:{now.strftime('%H:%M:%S')}", symbol=None,
                                   system=desk.ASK_SYSTEM, context=ctx, schema=desk.ASK_SCHEMA, model=desk.MODEL, max_tokens=4000)
                con.commit()
                return rec
    rec = await asyncio.get_running_loop().run_in_executor(None, work)
    return {k: rec.get(k) for k in ("id", "ts", "output", "error", "cost_inr", "latency_ms", "model")}


@app.post("/api/desk/review")
async def desk_review(day: str):
    if not desk.enabled():
        raise HTTPException(503, "desk off (no API key)")
    try:
        d = dt.date.fromisoformat(day)
    except ValueError:
        raise HTTPException(400, "day must be YYYY-MM-DD")
    now = dt.datetime.now(IST)
    if not rp.day_is_settled(d, now):
        raise HTTPException(409, "the review runs after 15:35")

    def work():
        with connect() as con, con.cursor() as cur:
            cur.execute("DELETE FROM desk_calls WHERE day=%s AND kind='review'", (d,))
            rec = ld.run_review(con, cur, ld.desk_redis(), d, dt.datetime.combine(d, dt.time(15, 40), IST) if d != now.date() else now, _prepare_day)
            con.commit()
            return rec
    rec = await asyncio.get_running_loop().run_in_executor(None, work)
    return {k: rec.get(k) for k in ("id", "ts", "output", "error", "cost_inr", "latency_ms", "model")}


# ---------- Trades (odds, size, gate) ----------
@app.get("/api/trades")
async def trades_day(day: str, at: str):
    try:
        d, at_dt = rp.parse_replay_args(day, at)
        now = dt.datetime.now(IST)
        rp.assert_not_future(at_dt, now)
    except rp.ReplayError as e:
        raise HTTPException(e.status_code, e.detail)

    settled = rp.day_is_settled(d, now)
    done = settled and await R.exists(f"tradesdone:{d}")

    def q():
        with connect() as con:
            rows = tr.rows_for_day(con, d, at_dt)
            return tr.get_settings(con), rows, bool(rows) or bool(tr.rows_for_day(con, d))
    settings, rows, has_rows = await asyncio.get_running_loop().run_in_executor(None, q)
    pending = settled and not has_rows and not done
    if pending:
        await _kick_prepare(d)
    return {**tr.trades_view(rows, settings, d, at_dt.strftime("%H:%M")), "pending": pending}


# ---------- Alarms board ----------
@app.get("/api/alarms")
async def alarms_board(day: str, at: str | None = None):
    now = dt.datetime.now(IST)
    try:
        d = dt.date.fromisoformat(day)
    except ValueError:
        raise HTTPException(400, "day must be YYYY-MM-DD")
    live = at is None and d == now.date()
    try:
        if live:
            at_dt = now
        else:
            d, at_dt = rp.parse_replay_args(day, at or "15:30")
            rp.assert_not_future(at_dt, now)
    except rp.ReplayError as e:
        raise HTTPException(e.status_code, e.detail)
    settled = rp.day_is_settled(d, now)
    # A preparation still running has the alarms in but not yet the pattern and trade rows: the board says so. Read
    # before the rows, so a preparation that ends in between costs one more poll, never an unfinished board called ready.
    preparing = settled and bool(await R.exists(f"prep:{d}"))
    backfilled = not settled or bool(await R.exists(f"tradesdone:{d}"))      # a preparation cut short (a restart) left the alarms without their trade rows

    def q():
        with connect() as con:
            need = settled and (not backfilled or al.replay_needed(con, d, al.scan_files()) or al.outcomes_needed(con, d))
            return bool(need), alm.board(con, ld.desk_redis(), d, at_dt, live, bool(need) or preparing)
    need, body = await asyncio.get_running_loop().run_in_executor(None, q)
    if need:
        await _kick_prepare(d)
    return json.loads(json.dumps(body, default=float))


# ---------- Inside open page ----------
@app.get("/api/inside-open/days")
async def inside_open_days():
    """The sessions the page offers (newest first) and the record under it."""
    now = dt.datetime.now(IST)

    def q():
        with connect() as con:
            return iop.index_body(con, now)
    return await asyncio.get_running_loop().run_in_executor(None, q)


@app.get("/api/inside-open")
async def inside_open_day(day: str):
    """One session of the Inside open alarm for the page to replay: rows with their 1-minute bars, the funnel, the Telegram
    texts. A settled day is cached for ten minutes; a live day is read fresh (the page asks again every 15 seconds)."""
    now = dt.datetime.now(IST)
    try:
        d = dt.date.fromisoformat(day)
    except ValueError:
        raise HTTPException(400, "day must be YYYY-MM-DD")
    if d > now.date():
        raise HTTPException(400, f"{d} has not happened yet")
    key = f"io:day:{d}"
    settled = rp.day_is_settled(d, now)
    raw = await R.get(key) if settled else None
    if not raw:
        def q():
            with connect() as con:
                return json.dumps(iop.day_body(con, d, now), separators=(",", ":"), default=float)
        raw = await asyncio.get_running_loop().run_in_executor(None, q)
        if settled:
            await R.set(key, raw, ex=600)
    return Response(content=raw, media_type="application/json")


# ---------- Watchlist page ----------
@app.get("/api/watchlist/days")
async def watchlist_days():
    """The sessions the Watchlist page offers: the last few as chips with their alarms and patterns, and every stored session."""
    now = dt.datetime.now(IST)
    # the settled days whose preparation is complete: only their boards and counts are kept (six sessions fit in three weeks)
    cand = [now.date() - dt.timedelta(days=i) for i in range(22)]
    flags = await asyncio.gather(*[R.exists(f"{k}:{d}") for d in cand for k in ("tradesdone", "prep")])
    done = {d for i, d in enumerate(cand) if flags[2 * i] and not flags[2 * i + 1]}

    def q():
        with connect() as con:
            return wl.days_body(con, now, done)
    return await asyncio.get_running_loop().run_in_executor(None, q)


@app.get("/api/watchlist/list")
async def watchlist_list():
    """The saved list: {items: [{s, on}], rev, set}. One list for every browser."""
    def q():
        with connect() as con:
            return wl.get_list(con)
    return await asyncio.get_running_loop().run_in_executor(None, q)


@app.post("/api/watchlist/list")
async def watchlist_list_change(body: dict):
    """One change to the saved list ({op: add | remove | show | hide | all | seed, ...}); answers the list as stored."""
    def work():
        with connect() as con:
            out = wl.save_list(con, body)
            con.commit()
            return out
    try:
        return await asyncio.get_running_loop().run_in_executor(None, work)
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.get("/api/watchlist/bars")
async def watchlist_bars(day: str, tf: str = "", symbols: str = ""):
    """The sessions before `day` in 15- or 75-minute candles, for the Watchlist chart's bigger candle sizes:
    {day, tf, n (candles in a session), sessions (oldest first), bars: {symbol: [[o, h, l, c, v] | null, ...]}, missing}."""
    try:
        d = dt.date.fromisoformat(day)
    except ValueError:
        raise HTTPException(400, "day must be YYYY-MM-DD")
    if d > dt.datetime.now(IST).date():
        raise HTTPException(400, f"{d} has not happened yet")
    try:
        syms, size = wl.parse_symbols(symbols), wl.parse_tf(tf)
    except ValueError as e:
        raise HTTPException(400, str(e))

    def q():
        with connect() as con:
            return wl.tf_body(con, d, syms, size)
    return await asyncio.get_running_loop().run_in_executor(None, q)


@app.get("/api/watchlist")
async def watchlist_day(day: str, symbols: str = ""):
    """One session for the Watchlist page to replay: the asked stocks with their bars, levels, usual move, board rows,
    pattern lifecycles and records, and the day's own parts (columns, latest alarms, the stock list for the search).
    A settled day that is not prepared yet says `pending` and is prepared, as on /api/alarms; a live day is read fresh
    (the page asks again every 15 seconds)."""
    now = dt.datetime.now(IST)
    try:
        d = dt.date.fromisoformat(day)
    except ValueError:
        raise HTTPException(400, "day must be YYYY-MM-DD")
    if d > now.date():
        raise HTTPException(400, f"{d} has not happened yet")
    try:
        syms = wl.parse_symbols(symbols)
    except ValueError as e:
        raise HTTPException(400, str(e))
    settled = rp.day_is_settled(d, now)
    preparing = settled and bool(await R.exists(f"prep:{d}"))
    backfilled = not settled or bool(await R.exists(f"tradesdone:{d}"))
    patdone = not settled or bool(await R.exists(f"patdone:{d}:{detector_hash()}"))
    try:
        st = await _pattern_stats_cached()
    except Exception:  # noqa: BLE001
        st = {}

    def q():
        with connect() as con:
            need = wl.needs_prepare(con, d, now, settled=settled, backfilled=backfilled, patdone=patdone)
            body = wl.day_body(con, d, syms, now, st, pending=need or preparing)
            return need, json.dumps(body, separators=(",", ":"), default=float)
    need, raw = await asyncio.get_running_loop().run_in_executor(None, q)
    if need:
        await _kick_prepare(d)
    return Response(content=raw, media_type="application/json")


@app.get("/api/trades/settings")
async def trades_settings():
    def q():
        with connect() as con:
            return tr.get_settings(con)
    return await asyncio.get_running_loop().run_in_executor(None, q)


@app.put("/api/trades/settings")
async def trades_settings_put(body: dict):
    def work():
        with connect() as con:
            return tr.put_settings(con, body)
    try:
        return await asyncio.get_running_loop().run_in_executor(None, work)
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.post("/api/trades/{row_id}/paper")
async def trades_paper(row_id: int, body: dict):
    note = str(body.get("note") or "").strip()

    def work():
        with connect() as con:
            return tr.log_paper(con, row_id, note) or tr.row_by_id(con, row_id)    # a second click returns the logged row
    row = await asyncio.get_running_loop().run_in_executor(None, work)
    if row is None:
        raise HTTPException(404, f"no trade row {row_id}")
    await R.publish("trades:updated", json.dumps({"at": dt.datetime.now(IST).strftime("%H:%M"), "new": 0}))
    return row


# ---------- Practice (the record of the Practice tab; the trading itself happens in the page) ----------
@app.get("/api/practice/sessions")
async def practice_sessions():
    def q():
        with connect() as con:
            return {"sessions": prc.sessions(con)}
    return await asyncio.get_running_loop().run_in_executor(None, q)


@app.post("/api/practice/sessions")
async def practice_save(body: dict):
    try:
        rec = prc.validate(body, _today())
    except ValueError as e:
        raise HTTPException(400, str(e))

    def work():
        with connect() as con:
            prc.save(con, rec)
            con.commit()
    await asyncio.get_running_loop().run_in_executor(None, work)
    return {"ok": True, "id": rec["id"]}


@app.websocket("/ws/scan")
async def ws_scan(ws: WebSocket):
    await ws.accept()
    ps = R.pubsub(); await ps.subscribe("scan:updated", "patterns:updated", "desk:updated", "trades:updated")
    try:
        raw = await R.get("scan:latest")
        if raw:
            await ws.send_text(raw)
        async for msg in ps.listen():
            if msg["type"] != "message":
                continue
            if msg["channel"] == "patterns:updated":
                await ws.send_text(json.dumps({"type": "patterns", "data": json.loads(msg["data"])}))
                continue
            if msg["channel"] == "desk:updated":
                await ws.send_text(json.dumps({"type": "desk", "data": json.loads(msg["data"])}))
                continue
            if msg["channel"] == "trades:updated":
                await ws.send_text(json.dumps({"type": "trades", "data": json.loads(msg["data"])}))
                continue
            raw = await R.get("scan:latest")
            if raw:
                await ws.send_text(raw)
    except WebSocketDisconnect:
        pass
    finally:
        await ps.unsubscribe("scan:updated", "patterns:updated", "desk:updated", "trades:updated")
