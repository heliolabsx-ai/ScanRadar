"""Per-day alerts: live rows written by the engine, replay rows computed here from
stored candles with core.backtest, and the outcome of each alert once the day is
over (what a trade taken at the alert did)."""
import os, json, glob, hashlib, logging, datetime as dt
import pandas as pd
from core.analytics import analyse
from core.asof import view_at
from core.rules import resample, trade_levels, continuous, join_sessions, story, validate_scan
from core.rules import LEAN, digest, strength, market_vote, market, apply_digest
from core.backtest import fires, outcome, prev_bars
from core.calendar import is_trading_day

from replay import IST, SETTLED, day_is_settled  # noqa: F401  (re-exported for tests)

SCAN_DIR = os.environ.get("SCAN_DIR", "/app/scans")
ALERT_SCHEMA = "2"      # bump when the code that builds replay rows changes: every stored row's scan hash then mismatches and recomputes
DIGEST_SCHEMA = "d1"    # the same for digest scans only (payload.digest): rows written by a build without it, or with another value, recompute
log = logging.getLogger("alerts")


def ist_day_bounds(day: dt.date) -> tuple[dt.datetime, dt.datetime]:
    start = dt.datetime.combine(day, dt.time(0), IST)
    return start, start + dt.timedelta(days=1)


def scan_files() -> list[tuple[dict, str]]:
    """(scan, hash) per valid `scans/*.json`; the hash covers ALERT_SCHEMA and the file bytes.
    A file that does not parse or fails core.rules.validate_scan is logged and skipped (as the engine does)."""
    out = []
    for p in sorted(glob.glob(os.path.join(SCAN_DIR, "*.json"))):
        try:
            with open(p, "rb") as f:
                b = f.read()
            sc = json.loads(b)
            validate_scan(sc)
        except (OSError, ValueError) as e:
            log.warning("bad scan %s: %s", p, e)
            continue
        salt = ALERT_SCHEMA + (DIGEST_SCHEMA if digest(sc) else "")
        out.append((sc, hashlib.sha256(salt.encode() + b).hexdigest()))
    return out


def side_levels(a: dict, side: str) -> tuple[float, float]:
    """(stop, target) for a trade on `side`, from analyse()'s levels. When the
    analysis direction agrees with the side its own stop/target are used; otherwise
    the same construction is applied for the trade's side."""
    ob = a.get("ob")
    if side == "long":
        if a["dir"] > 0:
            return float(a["stop"]), float(a["target"])
        return float(min(a["S1"], ob["lo"]) if ob else a["S1"]), float(a["R2"])
    if a["dir"] < 0:
        return float(a["stop"]), float(a["target"])
    return float(max(a["R1"], ob["hi"]) if ob else a["R1"]), float(a["S2"])


def _ctx(ref: dict) -> dict:
    return {"prev_day_close": ref.get("prev_close", 0), "prev_day_high": ref.get("prev_high", 0),
            "prev_day_low": ref.get("prev_low", 0)}


_PREV: dict = {}      # the previous session's frames for the day last asked about (continuous scans)


def prev_session_frames(con, day: dt.date) -> dict:
    """1-minute frames of the last stored session before `day` (empty when none)."""
    if _PREV.get("day") == day:
        return _PREV["frames"]
    start, _ = ist_day_bounds(day)
    with con.cursor() as cur:
        cur.execute("SELECT max((ts AT TIME ZONE 'Asia/Kolkata')::date) FROM candles_1m WHERE symbol='RELIANCE' AND ts < %s", (start,))
        prev = cur.fetchone()[0]
    import replay as rp
    frames = rp.load_day(con, prev) if prev else {}
    _PREV.clear(); _PREV.update({"day": day, "frames": frames})
    return frames


def _trade_payload(sym: str, df: pd.DataFrame, ref: dict, ts: pd.Timestamp, side: str, price: float, scan: dict | None = None,
                   prev1m: pd.DataFrame | None = None) -> dict:
    """Stop/target/outcome for a fire: the scan's own levels when it defines them and they
    resolve, else the analytics' pivot levels (basis "pivot")."""
    v = view_at(df, ts)
    if scan and scan.get("trade"):
        bars = join_sessions(prev_bars(scan, prev1m), resample(v, scan.get("timeframe", "5m")))
        lv = trade_levels(scan, bars, _ctx(ref), float(price))
        if lv:
            return {"stop": lv["stop"], "target": lv["target"], "levels": lv["basis"], "outcome": outcome(df, ts, side, price, lv["stop"], lv["target"])}
    a = analyse(sym, v, ref)
    if not a:
        return {}
    stop, target = side_levels(a, side)
    return {"stop": stop, "target": target, "levels": "pivot", "outcome": outcome(df, ts, side, price, stop, target)}


def _digest_replay(scan: dict, found: list[dict], frames: dict, refs: dict, prev: dict, leans: dict) -> None:
    """payload["digest"] for a digest scan's replay fires, as the engine writes it live: per fire minute, the ranks within
    the scan and the market's lean read on every symbol's bars at that minute (`leans` caches it per group and minute)."""
    dg, tf = digest(scan), scan.get("timeframe", "5m")
    by_ts: dict = {}
    for f in found:
        by_ts.setdefault(f["ts"], []).append(f)
    for ts, group in by_ts.items():
        key = (dg["group"], ts)
        if key not in leans:
            votes = []
            for sym, df in frames.items():
                ref = refs.get(sym)
                if not ref or not ref.get("prev_close"):
                    continue
                v = view_at(df, ts)
                if v.empty:
                    continue
                votes.append(market_vote(scan, join_sessions(prev_bars(scan, prev.get(sym)), resample(v, tf)), _ctx(ref)))
            leans[key] = market(votes, float((dg.get("market") or {}).get("lean", LEAN)))
        apply_digest(scan, group, leans[key])


def _replayed(cur, day: dt.date) -> dict[str, str]:
    """scan -> the hash it was last replayed under for the day (replay_done). For a scan that never fired on the day
    this mark is the only trace of the replay: it left no rows."""
    cur.execute("SELECT scan, scan_hash FROM replay_done WHERE day=%s", (day,))
    return {name: h for name, h in cur.fetchall()}


def _replay_current(have: dict, done: dict, name: str, h: str) -> bool:
    """A scan's replay of a day is up to date: its rows all carry the scan's hash, or it has none and was replayed under it."""
    rows = have.get(name)
    return rows == {h} if rows else done.get(name) == h


def replay_needed(con, day: dt.date, scans: list[tuple[dict, str]]) -> bool:
    """Cheap SQL-only check: is any scan not replayed over the day yet, or stored under an old hash?"""
    start, end = ist_day_bounds(day)
    with con.cursor() as cur:
        cur.execute("SELECT scan, payload->>'scan_hash' FROM alerts WHERE source='replay' AND ts>=%s AND ts<%s GROUP BY 1,2",
                    (start, end))
        have: dict[str, set] = {}
        for name, h in cur.fetchall():
            have.setdefault(name, set()).add(h)
        done = _replayed(cur, day)
    return any(not _replay_current(have, done, scan["name"], h) for scan, h in scans)


def outcomes_needed(con, day: dt.date) -> bool:
    start, end = ist_day_bounds(day)
    with con.cursor() as cur:
        cur.execute("SELECT 1 FROM alerts WHERE ts>=%s AND ts<%s AND NOT (COALESCE(payload,'{}'::jsonb) ? 'outcome') LIMIT 1",
                    (start, end))
        return cur.fetchone() is not None


def ensure_replay_alerts(con, day: dt.date, frames: dict, refs: dict, scans: list[tuple[dict, str]], now: dt.datetime) -> None:
    """Cache per (day, scan): recompute when missing or when the scan file changed
    (hash in payload, or in replay_done for a scan that did not fire). Never for a day still in progress."""
    if not day_is_settled(day, now) or not frames:
        return
    start, end = ist_day_bounds(day)
    with con.cursor() as cur:
        cur.execute("SELECT scan, payload->>'scan_hash' FROM alerts WHERE source='replay' AND ts>=%s AND ts<%s GROUP BY 1,2",
                    (start, end))
        have: dict[str, set] = {}
        for name, h in cur.fetchall():
            have.setdefault(name, set()).add(h)
        done = _replayed(cur, day)
        current = {scan["name"] for scan, _ in scans}
        leans: dict = {}                          # (digest group, fire minute) -> the market's lean, shared by the group's scans
        for gone in set(have) - current:          # scan file renamed/removed: its replay rows are orphans
            cur.execute("DELETE FROM alerts WHERE source='replay' AND scan=%s AND ts>=%s AND ts<%s", (gone, start, end))
        stale = sorted(set(done) - current)       # and so is its mark: left behind, a scan moved back would read "replayed, no fire"
        if stale:
            cur.execute("DELETE FROM replay_done WHERE day=%s AND scan = ANY(%s::text[])", (day, stale))
        for scan, h in scans:
            name = scan["name"]
            if _replay_current(have, done, name, h):
                continue
            cur.execute("DELETE FROM alerts WHERE source='replay' AND scan=%s AND ts>=%s AND ts<%s", (name, start, end))
            tf, side = scan.get("timeframe", "5m"), scan.get("side")
            cooldown = int(scan.get("alert", {}).get("cooldown_min", 30))
            prev = prev_session_frames(con, day) if continuous(scan) else {}
            dg = digest(scan)
            found = []
            for sym, df in frames.items():
                ref = refs.get(sym)
                if not ref or not ref.get("prev_close"):
                    continue
                for ts in fires(scan, df, _ctx(ref), cooldown, prev.get(sym)):
                    price = float(view_at(df, ts).close.iloc[-1])
                    payload = {"tf": tf, "scan_hash": h, "source": "replay", "side": side}
                    if side and scan.get("trade"):     # a scan without a trade block (break notes) carries side for the chip only
                        payload.update(_trade_payload(sym, df, ref, ts, side, price, scan, prev.get(sym)))
                    bars = None
                    if scan.get("story") or dg:   # the bars the engine saw at this minute, forming bar last
                        bars = join_sessions(prev_bars(scan, prev.get(sym)), resample(view_at(df, ts), tf))
                    if scan.get("story"):
                        st = story(scan, bars, _ctx(ref))
                        if st:
                            payload["story"] = st
                    found.append({"ts": ts, "symbol": sym, "price": price, "payload": payload,
                                  "strength": strength(scan, bars, _ctx(ref)) if dg else None})
            if dg and found:
                try:
                    _digest_replay(scan, found, frames, refs, prev, leans)
                except Exception:  # noqa: BLE001  the rows are stored all the same, unranked
                    log.exception("digest ranking of %s on %s failed", name, day)
            rows = [(f["ts"].to_pydatetime(), name, f["symbol"], f["price"], json.dumps(f["payload"], default=float)) for f in found]
            if rows:
                cur.executemany("INSERT INTO alerts(ts,scan,symbol,price,payload,source) VALUES(%s,%s,%s,%s,%s,'replay')", rows)
            cur.execute("INSERT INTO replay_done(day, scan, scan_hash) VALUES(%s,%s,%s) "       # replayed, with or without a fire
                        "ON CONFLICT (day, scan) DO UPDATE SET scan_hash=EXCLUDED.scan_hash, at=now()", (day, name, h))
    con.commit()


def ensure_outcomes(con, day: dt.date, frames: dict, refs: dict, scans: list[tuple[dict, str]], now: dt.datetime) -> None:
    """Fill payload.outcome for alerts of a settled day that lack it (live alerts)."""
    if not day_is_settled(day, now) or not frames:
        return
    start, end = ist_day_bounds(day)
    by_name = {s["name"]: s for s, _ in scans}
    with con.cursor() as cur:
        cur.execute("SELECT id, ts, scan, symbol, price, payload FROM alerts WHERE ts>=%s AND ts<%s AND NOT (COALESCE(payload,'{}'::jsonb) ? 'outcome')",
                    (start, end))
        todo = cur.fetchall()
        for aid, ts, name, sym, price, payload in todo:
            scan = by_name.get(name)
            side = scan.get("side") if scan else None
            df, ref = frames.get(sym), refs.get(sym)
            extra: dict = {"outcome": None, "side": side}          # ungradable rows are marked, not skipped
            p = payload or {}
            if side and df is not None and p.get("stop") is not None and p.get("target") is not None and price is not None:
                extra["outcome"] = outcome(df, pd.Timestamp(ts).tz_convert("Asia/Kolkata"), side, float(price), float(p["stop"]), float(p["target"]))   # the engine's levels
            elif side and scan.get("trade") and df is not None and ref and price is not None:   # never pivot-grade a scan without a trade block
                extra.update(_trade_payload(sym, df, ref, pd.Timestamp(ts).tz_convert("Asia/Kolkata"), side, float(price), scan) or {})
            cur.execute("UPDATE alerts SET payload = COALESCE(payload,'{}'::jsonb) || %s::jsonb WHERE id=%s",
                        (json.dumps(extra, default=float), aid))
    con.commit()


def _merge_key(r: dict) -> tuple:
    """What counts as "the same alarm" for a symbol: the scan, or the digest group when the row has one (the scans of a
    group are one alarm per stock: live reads the last tick, the replay the next minute's open, and a stock sitting on
    VWAP can land on the other side). The group is read from `payload.digest` or, on already shaped rows, `digest`."""
    p = r.get("payload")
    d = (p.get("digest") if isinstance(p, dict) else None) or r.get("digest")
    g = d.get("group") if isinstance(d, dict) else None
    return (f"group:{g}" if g else f"scan:{r['scan']}", r["symbol"])


def merge_live_replay(rows: list[dict]) -> list[dict]:
    """Drop a replay row when a live row for the same scan (or digest group) + symbol sits within ±1 minute."""
    live: dict[tuple, list] = {}
    for r in rows:
        if r.get("source") == "live":
            live.setdefault(_merge_key(r), []).append(r["ts"])
    out = []
    for r in rows:
        if r.get("source") == "replay" and any(abs((t - r["ts"]).total_seconds()) <= 60 for t in live.get(_merge_key(r), ())):
            continue
        out.append(r)
    return out


def alerts_for_day(con, day: dt.date) -> list[dict]:
    start, end = ist_day_bounds(day)
    with con.cursor() as cur:
        cur.execute("SELECT id, ts, scan, symbol, price, payload, source FROM alerts WHERE ts>=%s AND ts<%s ORDER BY ts DESC", (start, end))
        rows = [{"id": i, "ts": ts.astimezone(IST), "scan": sc, "symbol": sym, "price": pr, "payload": p or {}, "source": src}
                for i, ts, sc, sym, pr, p, src in cur.fetchall()]
    rows = merge_live_replay(rows)
    return [{"id": r["id"], "ts": r["ts"].isoformat(), "scan": r["scan"], "symbol": r["symbol"], "price": r["price"],
             "tf": r["payload"].get("tf"), "source": r["source"], "side": r["payload"].get("side"),
             "stop": r["payload"].get("stop"), "target": r["payload"].get("target"),
             "outcome": r["payload"].get("outcome"), "story": r["payload"].get("story"),
             "digest": r["payload"].get("digest")} for r in rows]


def symbol_history(con, symbol: str, days: int, before: dt.date | None = None, now: dt.datetime | None = None) -> list[dict]:
    """One symbol's alerts over the last `days` trading sessions strictly before `before` (default today),
    live and replay merged, newest first, in the `alerts_for_day` row shape. Sessions are counted with the
    trading calendar (weekends and NSE_HOLIDAYS skipped), so a quiet stock still gets a 20-session window."""
    now = now or dt.datetime.now(IST)
    end = before or now.astimezone(IST).date()
    d, left = end, max(1, days)
    while left > 0:
        d -= dt.timedelta(days=1)
        if is_trading_day(d):
            left -= 1
    since = dt.datetime.combine(d, dt.time(0, 0), IST)
    with con.cursor() as cur:
        cur.execute("SELECT id, ts, scan, symbol, price, payload, source FROM alerts WHERE symbol=%s AND ts>=%s AND ts<%s ORDER BY ts DESC",
                    (symbol, since, dt.datetime.combine(end, dt.time(0, 0), IST)))
        rows = [{"id": i, "ts": ts.astimezone(IST), "scan": sc, "symbol": sym, "price": pr, "payload": p or {}, "source": src}
                for i, ts, sc, sym, pr, p, src in cur.fetchall()]
    return [{"id": r["id"], "ts": r["ts"].isoformat(), "scan": r["scan"], "symbol": r["symbol"], "price": r["price"],
             "tf": r["payload"].get("tf"), "source": r["source"], "side": r["payload"].get("side"),
             "stop": r["payload"].get("stop"), "target": r["payload"].get("target"),
             "outcome": r["payload"].get("outcome"), "story": r["payload"].get("story")} for r in merge_live_replay(rows)]


def recent_alerts(con, limit: int) -> list[dict]:
    """The latest `limit` alerts across days, live and replay merged, newest first, each with its id."""
    with con.cursor() as cur:
        cur.execute("SELECT id,ts,scan,symbol,price,payload,source FROM alerts ORDER BY ts DESC LIMIT %s", (limit * 2,))
        rows = [{"id": r[0], "ts": r[1].astimezone(IST), "scan": r[2], "symbol": r[3], "price": r[4],
                 "tf": (r[5] or {}).get("tf"), "source": r[6], "side": (r[5] or {}).get("side"),
                 "outcome": (r[5] or {}).get("outcome"), "digest": (r[5] or {}).get("digest")} for r in cur.fetchall()]
    return [dict(r, ts=r["ts"].isoformat()) for r in merge_live_replay(rows)][:limit]


def aggregate_stats(rows: list[dict]) -> list[dict]:
    """rows: {ts, scan, symbol, source, outcome}. Live and replay rows for the same fire
    are counted once (live wins); rows with outcome None count as fires only."""
    by_day: dict = {}
    for r in rows:
        by_day.setdefault(r["ts"].astimezone(IST).date(), []).append(r)
    agg: dict[str, dict] = {}
    for day_rows in by_day.values():
        for r in merge_live_replay(day_rows):
            s = agg.setdefault(r["scan"], {"scan": r["scan"], "fires": 0, "target": 0, "stop": 0, "r30": [], "r60": []})
            s["fires"] += 1
            o = r.get("outcome") or {}
            if o.get("hit") in ("target", "stop"):
                s[o["hit"]] += 1
            for k in ("r30", "r60"):
                if o.get(k) is not None:
                    s[k].append(float(o[k]))
    out = []
    for s in agg.values():
        decided = s["target"] + s["stop"]
        out.append({"scan": s["scan"], "fires": s["fires"],
                    "hit_rate": (s["target"] / decided * 100) if decided else None,
                    "avg_r30": (sum(s["r30"]) / len(s["r30"])) if s["r30"] else None,
                    "avg_r60": (sum(s["r60"]) / len(s["r60"])) if s["r60"] else None})
    return sorted(out, key=lambda x: x["scan"])


def scan_stats(con, days: int) -> list[dict]:
    """Per-scan hit rate and average returns over roughly the last N trading days."""
    since = dt.datetime.now(IST) - dt.timedelta(days=int(days * 7 / 5) + 3)
    with con.cursor() as cur:
        cur.execute("SELECT ts, scan, symbol, source, payload->'outcome', payload->'digest'->>'group' FROM alerts WHERE ts>=%s AND payload ? 'outcome'", (since,))
        rows = [{"ts": ts, "scan": sc, "symbol": sym, "source": src, "outcome": o, "digest": {"group": g} if g else None}
                for ts, sc, sym, src, o, g in cur.fetchall()]
    return aggregate_stats(rows)
