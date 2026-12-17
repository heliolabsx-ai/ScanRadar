"""The Watchlist page (web/watchlist.html): a saved list of stocks and, for one session, everything the site knows
about each of them in one place: yesterday's levels, its usual move inside a day, its one-minute bars, its rows of the
Alarms board (PDH / PDL breaks and fades, Inside open, patterns, the other board scans), the lifecycle of every pattern,
why the Inside open alarm left it out, and its own record with each system over its 20 sessions before.

The page replays a session on its own clock and cuts everything at that minute itself, so a settled day is handed over
whole; a live day holds what is stored so far and is read again every 15 seconds. Nothing here places an order or sends
a message. The pure functions come first (tests/test_watchlist.py), the loaders and the saved list after them.
All times IST; a minute index counts from 09:15."""
import datetime as dt
import json
import logging
import re
import threading
import time

import numpy as np

log = logging.getLogger("watchlist")
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
END = 375                    # one-minute bars in a session, 09:15 to 15:30
FIRE = 5                     # 09:20, the minute the Inside open alarm is decided
USUAL_N = 20                 # sessions the usual move is averaged over
USUAL_MIN_BARS = 200         # a session with fewer stored bars says too little about the day's move
USUAL_WINDOW = 30            # stored sessions read to find the last USUAL_N usable ones
HIST_DAYS = 20               # sessions of a stock's own record with each system
MAX_SYMBOLS = 60             # stocks in one request, and on the saved list
CHIPS = 6                    # sessions offered as chips, newest first
TF_SESSIONS = {15: 4, 75: 19}            # candle size in minutes -> the stored sessions before the day its chart shows
SCANS = ("PDH break", "PDL break", "PDH fade", "PDL fade", "Inside open long", "Inside open short", "B0101", "PDL 10:05 short")
BREAKS = (("PDH break", "PDH fade"), ("PDL break", "PDL fade"))
BREAK_COLS = ("pdh_brk", "pdl_brk")
LIST_KEY = "current"
_SYM = re.compile(r"^[A-Z0-9][A-Z0-9&_.\-]{0,24}$")
_NO_USUAL = {"U": None, "F": None, "hu": [], "hd": []}


# ---------- small helpers ----------
def _dt(x) -> dt.datetime:
    if isinstance(x, str):
        x = dt.datetime.fromisoformat(x)
    return (x if x.tzinfo else x.replace(tzinfo=IST)).astimezone(IST)


def _m(x) -> int:
    """Minutes since 09:15 of a datetime or an ISO stamp."""
    t = _dt(x)
    return t.hour * 60 + t.minute - 555


def _r2(x):
    return None if x is None else round(float(x), 2)


def flat_minute(flat_by: str) -> int:
    return int(flat_by[:2]) * 60 + int(flat_by[3:5]) - 555


def day_label(d: dt.date) -> str:
    return f"{d:%a} {d.day} {d:%b}"


def parse_symbols(text) -> list[str]:
    """'M&M, forcemot' -> ['M&M', 'FORCEMOT']: upper case, the order kept, a repeat dropped. ValueError names `symbols`."""
    out: list[str] = []
    for raw in str(text or "").split(","):
        s = raw.strip().upper()
        if not s or s in out:
            continue
        if not _SYM.match(s):
            raise ValueError(f"symbols: {raw.strip()[:30]!r} is not a stock symbol")
        out.append(s)
    if len(out) > MAX_SYMBOLS:
        raise ValueError(f"symbols: at most {MAX_SYMBOLS} stocks in one request")
    return out


# ---------- the usual move ----------
def legs(o, h, l, c) -> tuple[float, float]:
    """The biggest rise (a low to a later high) and the biggest fall (a high to a later low) inside one session, in
    percent. A move inside a single bar counts only when the bar closed that way. When the wicks say over 2 points more
    than the candle bodies do, a single freak print made the difference and the bodies are taken."""
    o, h, l, c = (np.asarray(x, dtype=float) for x in (o, h, l, c))
    up = np.where(c >= o, h / l - 1, 0.0)
    dn = np.where(c <= o, 1 - l / h, 0.0)
    hb, lb = np.maximum(o, c), np.minimum(o, c)
    upb = np.where(c >= o, c / o - 1, 0.0)
    dnb = np.where(c <= o, 1 - c / o, 0.0)
    if len(o) > 1:
        up[1:] = np.maximum(up[1:], h[1:] / np.minimum.accumulate(l)[:-1] - 1)
        dn[1:] = np.maximum(dn[1:], 1 - l[1:] / np.maximum.accumulate(h)[:-1])
        upb[1:] = np.maximum(upb[1:], hb[1:] / np.minimum.accumulate(lb)[:-1] - 1)
        dnb[1:] = np.maximum(dnb[1:], 1 - lb[1:] / np.maximum.accumulate(hb)[:-1])
    u, d, ub, db = (float(x.max()) * 100 for x in (up, dn, upb, dnb))
    return (ub if u - ub > 2 else u), (db if d - db > 2 else d)


def usual(pairs) -> dict:
    """`pairs`: the (rise, fall) of each usable session before the day, oldest first. U / F = the average of the last
    USUAL_N of them, hu / hd those values; nothing under USUAL_N sessions."""
    if len(pairs) < USUAL_N:
        return dict(_NO_USUAL)
    last = list(pairs)[-USUAL_N:]
    return {"U": sum(float(u) for u, _ in last) / USUAL_N, "F": sum(float(d) for _, d in last) / USUAL_N,
            "hu": [round(float(u), 2) for u, _ in last], "hd": [round(float(d), 2) for _, d in last]}


# ---------- one stock's session ----------
def fill(bars, poi) -> dict | None:
    """`bars`: (minute, open, high, low, close, volume, oi) as stored. The session as END slots: a missing minute is a
    flat bar at the last close without volume (before the first bar: at the first close). `oi` = open interest against
    yesterday's (`poi`) in 0.01 %, 0 when unknown, a missing minute keeping the last. `n` = the stored bars, `last` =
    the last stored minute. None without a bar inside the session."""
    o, h, l, c, v, oi = ([None] * END for _ in range(6))
    n, last = 0, -1
    for m, bo, bh, bl, bc, bv, boi in bars:
        if not 0 <= m < END:
            continue
        o[m], h[m], l[m], c[m], v[m], oi[m] = float(bo), float(bh), float(bl), float(bc), int(bv or 0), int(boi or 0)
        n, last = n + 1, max(last, m)
    if not n:
        return None
    px, lo = next(x for x in c if x is not None), 0
    for m in range(END):
        if c[m] is None:
            o[m] = h[m] = l[m] = c[m] = px
            v[m], oi[m] = 0, lo
        px, lo = c[m], oi[m] or lo
    return {"o": o, "h": h, "l": l, "c": c, "v": v, "n": n, "last": last,
            "oi": [round((x / poi - 1) * 10000) if poi and x else 0 for x in oi]}


def prev5(f: dict) -> list:
    """A filled session as 75 five-minute bars [high, low, close]: what the page's market structure reads of yesterday."""
    return [[max(f["h"][i:i + 5]), min(f["l"][i:i + 5]), f["c"][i + 4]] for i in range(0, END, 5)]


def buckets(bars, tf: int) -> list:
    """`bars`: (minute, open, high, low, close[, volume]) of one session as stored. The session in candles of `tf`
    minutes from 09:15: END // tf slots, each [open, high, low, close, volume], or None where no minute of the candle
    is stored (a backfilled day ends at 15:14, so its last 15-minute candle is empty)."""
    out: list = [None] * (END // tf)
    for b in sorted(bars, key=lambda x: x[0]):
        m = b[0]
        if not 0 <= m < END:
            continue
        o, h, l, c = float(b[1]), float(b[2]), float(b[3]), float(b[4])
        v = int(b[5] or 0) if len(b) > 5 else 0
        slot = out[m // tf]
        if slot is None:
            out[m // tf] = [o, h, l, c, v]
        else:
            slot[1], slot[2], slot[3], slot[4] = max(slot[1], h), min(slot[2], l), c, slot[4] + v
    return out


def parse_tf(text) -> int:
    """'15' -> 15: a candle size whose chart shows earlier sessions. ValueError names `tf`."""
    s = str("" if text is None else text).strip()
    if s.isdigit() and int(s) in TF_SESSIONS:
        return int(s)
    raise ValueError("tf: the candle size must be " + " or ".join(str(k) for k in TF_SESSIONS))


def sector(ref: dict) -> str:
    """The stock's sector for the page; a stock the sector map does not know (OTHERS on the dashboard) has none."""
    sec = (ref or {}).get("sector") or ""
    return "" if sec == "OTHERS" else sec


def stock_view(sym: str, ref: dict, f: dict, um: dict, prev: list) -> dict:
    """One stock as the page reads it: yesterday's levels, the usual move, the filled session, yesterday in 5-minute bars."""
    r3 = lambda x: None if x is None else round(float(x), 3)          # noqa: E731
    return {"s": sym, "sec": sector(ref), "pc": float(ref["prev_close"]), "ph": float(ref["prev_high"]),
            "pl": float(ref["prev_low"]), "av": round(float(ref.get("avg_vol_1m") or 0), 1), "poi": int(ref.get("prev_oi") or 0),
            "U": r3(um.get("U")), "F": r3(um.get("F")), "hu": um.get("hu") or [], "hd": um.get("hd") or [],
            "o": f["o"], "h": f["h"], "l": f["l"], "c": f["c"], "v": f["v"], "oi": f["oi"], "n": f["n"], "last": f["last"],
            "prev": prev}


# ---------- the board's rows ----------
def board_rows(rows: list[dict]) -> list[dict]:
    """The Alarms board's rows (alarms.assemble) in the page's short shape: `m` = the row's minute, `odds` = [target %,
    stop %, verdict] of the replay odds, `past` = the first letter of each of the last past-session results,
    `hit` / `x` / `xp` = how and when it ended (null while open; "none" = closed at flat-by)."""
    out = []
    for r in rows:
        odds = r.get("odds") or {}
        mc, oc = odds.get("mc") or {}, r.get("outcome") or {}
        out.append({"ref": r["ref"], "col": r["col"], "m": _m(r["ts"]), "s": r["symbol"], "side": r.get("side"), "setup": r.get("setup"),
                    "origin": r.get("origin"), "px": _r2(r.get("price")), "stop": _r2(r.get("stop")), "tgt": _r2(r.get("target")),
                    "rr": _r2(r.get("rr")), "odds": [mc.get("target_pct"), mc.get("stop_pct"), odds.get("verdict")] if mc else None,
                    "past": [str(p[1])[:1] for p in (r.get("past") or [])], "sh": r.get("shares"), "risk": r.get("risk_inr"),
                    "gate": r.get("gate"), "hit": oc.get("hit"), "x": _m(oc["settled_at"]) if oc.get("settled_at") else None,
                    "xp": _r2(oc.get("exit_px")), "story": r.get("story"), "star": r.get("star"), "rank": r.get("rank"),
                    "of": r.get("of"), "mkt": r.get("market")})
    return out


def distinct(rows: list[dict]) -> list[dict]:
    """The board's rows counted once each. The site merges a replay row into a live row within 60 s; a live alarm that
    rang a minute late sits 62 to 64 s from its replay copy, so both come back. A replay alert row within 3 minutes of a
    live row of the same stock and column is that copy (the page's ScanWL.merge goes by the same rule). Pattern rows are
    never merged."""
    live: dict = {}
    for r in rows:
        if r["origin"] == "live" and r["col"] != "pat":
            live.setdefault((r["s"], r["col"]), []).append(r["m"])
    return [r for r in rows if not (r["origin"] == "replay" and r["col"] != "pat"
                                    and any(abs(m - r["m"]) <= 3 for m in live.get((r["s"], r["col"]), ())))]


# ---------- patterns ----------
def pattern_view(p: dict, day: dt.date, stats: dict | None) -> dict | None:
    """One stored pattern (patterns.stored_rows) as its lifecycle on the day: `st` = [[minute, state], ...] with state
    forming | retest | triggered | failed | gone (abandoned or replaced), read from the row's own timestamps through
    patterns.rows_at, so every state is what the Patterns tab shows at that minute. `by` = for each state it was in, the
    score and the recorded T1 hit rate at that state (`own`: the record is this kind's at this score, not the kind's
    whole record). How it ended is not sent: the page grades T1 and the stop on the bars up to its clock.
    None for a pattern that was never on the list."""
    import patterns as pt
    marks = {p[k] for k in ("formed_at", "triggered_at", "failed_at", "abandoned_at", "superseded_at") if p.get(k) is not None}
    until = (p.get("facts") or {}).get("retest_until")
    if until:
        marks.add(_dt(until))
    st, by = [], {}
    for at in sorted(marks):
        if at < p["formed_at"]:
            continue
        rows = pt.rows_at([p], at)
        state = rows[0]["state"] if rows else "gone"
        if st and st[-1][1] == state:
            continue
        if not st and state == "gone":
            return None
        st.append([_m(at), state])
        if state == "gone":
            break
        if state not in by:
            cf = pt.confidence(stats, p["kind"], rows[0]["score"], state)
            by[state] = {"score": rows[0]["score"], "conf": cf.get("hit_rate_t1") if cf else None, "n": cf.get("n") if cf else None,
                         "own": bool(cf and str(cf.get("basis") or "").startswith("score"))}
    if not st:
        return None
    pts = []
    for q in p.get("points") or []:
        try:
            t = _dt(q["ts"])
        except (KeyError, TypeError, ValueError):
            continue
        if t.date() == day and q.get("price") is not None:
            pts.append([_m(t), _r2(q["price"])])
    return {"id": p.get("id"), "s": p["symbol"], "kind": p["kind"], "side": p["side"], "f": st[0][0],
            "t": _m(p["triggered_at"]) if p.get("triggered_at") is not None else None, "neck": _r2(p.get("neckline")),
            "entry": _r2(p.get("entry")), "stop": _r2(p.get("stop")), "t1": _r2((p.get("facts") or {}).get("target1")),
            "t2": _r2(p.get("target")), "st": st, "by": by, "pts": pts}


# ---------- a stock's own record ----------
def _one_each(rows: list[dict]) -> list[dict]:
    """One alarm, one row: a replay row within 3 minutes of a live row of the same scan is its copy (see `distinct`)."""
    live: dict = {}
    for x in rows:
        if x.get("source") == "live":
            live.setdefault(x["scan"], []).append(_dt(x["ts"]))
    return [x for x in rows if not (x.get("source") == "replay"
                                    and any(abs((t - _dt(x["ts"])).total_seconds()) <= 180 for t in live.get(x["scan"], ())))]


def records(rows: list[dict]) -> dict:
    """`rows`: one stock's alerts over its sessions before the day (alerts.symbol_history). Per system
    [alarms, target first, stopped first, closed flat]; for a break note [days with a break, days a fade alarm followed]."""
    by: dict = {}
    days: dict = {}
    for x in _one_each(rows):
        sc = x["scan"]
        if sc not in SCANS:
            continue
        hit = (x.get("outcome") or {}).get("hit")
        r = by.setdefault(sc, [0, 0, 0, 0])
        r[0] += 1; r[1] += hit == "target"; r[2] += hit == "stop"; r[3] += hit == "none"
        days.setdefault(sc, set()).add(_dt(x["ts"]).date())
    for line, fade in BREAKS:
        if line in by:
            by[line] = [len(days[line]), len(days[line] & days.get(fade, set()))]
    return by


# ---------- the body ----------
def assemble(day: dt.date, *, symbols, live: bool, final: bool, last, pending: bool, settings: dict, universe, cols, board,
             stocks, missing, patterns, why, hist, n_patterns: int, list_rev) -> dict:
    """GET /api/watchlist. `board` = the whole day's board rows (board_rows); the asked stocks get theirs as stored
    (the page merges a live row with its replay copy), `recent` = [minute, symbol] of every alarm of the day that is
    not a break note, oldest first (the empty search box offers the latest of them), `counts` what the day chip says."""
    want = set(symbols)
    seen = distinct(board)
    return {"day": day.isoformat(), "label": day_label(day), "live": live, "final": final, "last": last, "pending": pending,
            "fire": FIRE, "flat": flat_minute(settings["flat_by"]), "flat_by": settings["flat_by"], "settings": settings,
            "list_rev": list_rev, "universe": universe,
            "cols": [{"key": c["key"], "name": c["name"], "sub": c.get("sub"), "rec": (c.get("record") or {}).get("text")} for c in cols],
            "rows": [r for r in board if r["s"] in want],
            "recent": sorted([r["m"], r["s"]] for r in seen if r["col"] not in BREAK_COLS),
            "counts": {"alarms": len(seen), "patterns": n_patterns},
            "stocks": stocks, "missing": missing, "pats": patterns, "why": why, "hist": hist}


# ---------- the saved list ----------
def apply_op(items: list[dict], body, known: set, unset: bool = False) -> list[dict]:
    """The saved list after one change; the list handed in is left alone. `body`:
      {op: add, s}     a new stock goes first; a saved one is shown where it is (only add asks that it is an F&O stock)
      {op: remove, s}  {op: show, s}  {op: hide, s}     a stock that is not on the list: nothing to do
      {op: all, on}    show or hide every stock
      {op: seed, items: [{s, on}]}     fills a list that was never set (`unset`), and only that
    ValueError names the field."""
    cur = [{"s": str(i["s"]), "on": bool(i.get("on", True))} for i in items]
    if not isinstance(body, dict):
        raise ValueError("op: the body must be an object")
    op = body.get("op")
    if op == "all":
        if not isinstance(body.get("on"), bool):
            raise ValueError("on: must be true or false")
        return [{"s": i["s"], "on": body["on"]} for i in cur]
    if op == "seed":
        if not unset:
            return cur
        if not isinstance(body.get("items"), list):
            raise ValueError("items: must be a list")
        out: list[dict] = []
        for i in body["items"]:
            s = str((i.get("s") if isinstance(i, dict) else i) or "").strip().upper()
            if s in known and len(out) < MAX_SYMBOLS and all(o["s"] != s for o in out):
                out.append({"s": s, "on": bool(i.get("on", True)) if isinstance(i, dict) else True})
        return out
    if op not in ("add", "remove", "show", "hide"):
        raise ValueError("op: must be add, remove, show, hide, all or seed")
    s = str(body.get("s") or "").strip().upper()
    if not _SYM.match(s):
        raise ValueError("s: a stock symbol is required")
    if op == "remove":
        return [i for i in cur if i["s"] != s]
    at = next((i for i in cur if i["s"] == s), None)
    if at is not None:
        at["on"] = op != "hide"
        return cur
    if op != "add":
        return cur
    if s not in known:
        raise ValueError(f"s: {s} is not an F&O stock on the site")
    if len(cur) >= MAX_SYMBOLS:
        raise ValueError(f"s: the list is full ({MAX_SYMBOLS} stocks); remove one first")
    return [{"s": s, "on": True}] + cur


def _clean(items) -> list[dict]:
    return [{"s": str(i["s"]), "on": bool(i.get("on", True))} for i in (items or []) if isinstance(i, dict) and i.get("s")]


def get_list(con) -> dict:
    """{items: [{s, on}], rev, set}; `set` false = the list was never saved (the page may seed it)."""
    with con.cursor() as cur:
        cur.execute("SELECT items, rev FROM watchlist WHERE key = %s", (LIST_KEY,))
        rec = cur.fetchone()
    return {"items": _clean(rec[0]), "rev": int(rec[1]), "set": True} if rec else {"items": [], "rev": 0, "set": False}


def save_list(con, body) -> dict:
    """Apply one change (`apply_op`) to the stored list inside the caller's transaction; two browsers changing it at the
    same moment take turns. The row is written when the list changed, or when a seed set it. ValueError names the field."""
    with con.cursor() as cur:
        cur.execute("SELECT pg_advisory_xact_lock(hashtext('watchlist:' || %s))", (LIST_KEY,))
        cur.execute("SELECT items, rev FROM watchlist WHERE key = %s", (LIST_KEY,))
        rec = cur.fetchone()
        items, rev, unset = (_clean(rec[0]), int(rec[1]), False) if rec else ([], 0, True)
        cur.execute("SELECT symbol FROM instruments")
        known = {s for (s,) in cur.fetchall()}
        new = apply_op(items, body, known, unset)
        seeded = unset and isinstance(body, dict) and body.get("op") == "seed"
        if new != items or seeded:
            rev += 1
            cur.execute("INSERT INTO watchlist(key, items, rev, updated_at) VALUES(%s, %s::jsonb, %s, now()) "
                        "ON CONFLICT (key) DO UPDATE SET items = EXCLUDED.items, rev = EXCLUDED.rev, updated_at = EXCLUDED.updated_at",
                        (LIST_KEY, json.dumps(new), rev))
            unset = False
    return {"items": new, "rev": rev, "set": not unset}


def _list_rev(con):
    """The saved list's revision for the page to notice a change made elsewhere; None when it cannot be read."""
    try:
        with con.cursor() as cur:
            cur.execute("SELECT rev FROM watchlist WHERE key = %s", (LIST_KEY,))
            rec = cur.fetchone()
        return int(rec[0]) if rec else 0
    except Exception:  # noqa: BLE001
        con.rollback()
        log.exception("watchlist revision could not be read")
        return None


# ---------- loaders (Postgres) ----------
_MEMO: dict = {}             # key -> (expires at, value); what a stock did before a day does not change during it
_MEMO_MAX = 1500
_BEFORE_CHUNK = 10           # stocks whose 30 sessions of one-minute bars are read in one query (about 110,000 rows)
_BEFORE_LOCK = threading.Lock()          # one such read at a time: a second request waits and then finds the answer kept


def _memo_get(key):
    hit = _MEMO.get(key)
    return hit[1] if hit and hit[0] > time.monotonic() else None


def _memo_put(key, value, ttl: float):
    while len(_MEMO) >= _MEMO_MAX:
        try:
            _MEMO.pop(next(iter(_MEMO)))
        except (StopIteration, KeyError, RuntimeError):
            break
    _MEMO[key] = (time.monotonic() + ttl, value)
    return value


def _session(day: dt.date) -> tuple[dt.datetime, dt.datetime]:
    start = dt.datetime.combine(day, dt.time(9, 15), IST)
    return start, start + dt.timedelta(minutes=END)


def _day_bars(con, day: dt.date, syms: list[str]) -> dict:
    """{symbol: [(minute, o, h, l, c, v, oi)]} of the session, as stored."""
    if not syms:
        return {}
    start, end = _session(day)
    out: dict = {}
    with con.cursor() as cur:
        cur.execute("SELECT symbol, ts, open, high, low, close, volume, oi FROM candles_1m WHERE symbol = ANY(%s) AND ts >= %s AND ts < %s "
                    "ORDER BY symbol, ts", (syms, start, end))
        for s, ts, o, h, l, c, v, oi in cur.fetchall():
            if o is None or h is None or l is None or c is None:
                continue
            out.setdefault(s, []).append((_m(ts), o, h, l, c, v, oi))
    return out


def _sessions_before(con, day: dt.date) -> list[dt.date]:
    """The last USUAL_WINDOW stored sessions strictly before `day`, newest first (core/sessions.py's rule)."""
    from core import sessions
    key = ("sessions", day)
    hit = _memo_get(key)
    if hit is None:
        rows = sessions.counts(con, before=dt.datetime.combine(day, dt.time(0), IST))
        hit = _memo_put(key, [d for d, n in rows if n >= sessions.MIN_BARS][:USUAL_WINDOW], 600)
    return hit


def before(by_day: dict, days: list[dt.date]) -> dict:
    """`by_day`: {date: [(minute, o, h, l, c)]} of one stock, `days`: the stored sessions before the day, newest first.
    Its usual move from the sessions that hold enough bars, and the session just before as 5-minute bars (`prev`)."""
    pairs = []
    for d in sorted(days):
        b = by_day.get(d) or []
        if len(b) < USUAL_MIN_BARS or min(min(x[1:5]) for x in b) <= 0:
            continue
        pairs.append(legs([x[1] for x in b], [x[2] for x in b], [x[3] for x in b], [x[4] for x in b]))
    f = fill([(x[0], x[1], x[2], x[3], x[4], 0, 0) for x in by_day.get(days[0]) or []], 0) if days else None
    return {**usual(pairs), "prev": prev5(f) if f else []}


def before_tf(by_day: dict, days: list[dt.date]) -> dict:
    """`by_day`: {date: [(minute, o, h, l, c[, v])]} of one stock, `days`: the stored sessions before the day, newest
    first. {candle size: {date: that session in candles of the size}} for the newest TF_SESSIONS[size] sessions: what
    the page's chart shows to the left of the day. A session without a bar, or with a price of zero, is left out."""
    out: dict = {}
    for tf, n in TF_SESSIONS.items():
        keep: dict = {}
        for d in days[:n]:
            b = by_day.get(d) or []
            if not b or min(min(x[1:5]) for x in b) <= 0:
                continue
            got = buckets(b, tf)
            if any(x is not None for x in got):
                keep[d.isoformat()] = got
        out[tf] = keep
    return out


def tf_view(past: dict, days: list[dt.date], tf: int) -> dict:
    """`past`: {symbol: what _before() keeps}, `days`: the sessions the chart shows before the day. Every stock on the
    same sessions, oldest first: `bars[symbol]` = one slot per candle, session after session, None for a candle (or a
    whole session) the stock has no bar in. A stock without a bar in any of them comes back in `missing`."""
    want = [d.isoformat() for d in sorted(days)]
    n = END // tf
    bars: dict = {}
    missing: list = []
    for s, p in past.items():
        by = ((p or {}).get("tf") or {}).get(tf) or {}
        if not any(d in by for d in want):
            missing.append(s)
            continue
        row: list = []
        for d in want:
            row.extend(by.get(d) or [None] * n)
        bars[s] = row
    return {"sessions": want, "bars": bars, "missing": missing}


def _before(con, day: dt.date, syms: list[str]) -> dict:
    """{symbol: {U, F, hu, hd, prev, tf}} from the candles of the sessions before `day`; kept an hour per stock and day.
    Read _BEFORE_CHUNK stocks at a time and by one request at a time: sixty stocks are 675,000 one-minute rows, which
    read in one go held a few hundred MB on the small server."""
    out = {s: hit for s in syms if (hit := _memo_get(("before", s, day))) is not None}
    if len(out) == len(syms):
        return out
    with _BEFORE_LOCK:
        ask = []
        for s in syms:
            if s in out:
                continue
            hit = _memo_get(("before", s, day))                 # another request may have read it while this one waited
            if hit is None:
                ask.append(s)
            else:
                out[s] = hit
        days = _sessions_before(con, day) if ask else []
        want = set(days)
        for i in range(0, len(ask), _BEFORE_CHUNK):
            part = ask[i:i + _BEFORE_CHUNK]
            got: dict = {s: {} for s in part}
            if days:
                with con.cursor() as cur:
                    cur.execute("SELECT symbol, ts, open, high, low, close, volume FROM candles_1m WHERE symbol = ANY(%s) AND ts >= %s AND ts < %s "
                                "ORDER BY symbol, ts", (part, _session(days[-1])[0], dt.datetime.combine(day, dt.time(0), IST)))
                    for s, ts, o, h, l, c, v in cur.fetchall():
                        if o is None or h is None or l is None or c is None:
                            continue
                        t = ts.astimezone(IST)
                        m = t.hour * 60 + t.minute - 555
                        if 0 <= m < END and t.date() in want:
                            got[s].setdefault(t.date(), []).append((m, o, h, l, c, v))
            for s in part:
                out[s] = _memo_put(("before", s, day), {**before(got[s], days), "tf": before_tf(got[s], days)}, 3600)
    return out


def _patterns(con, day: dt.date, syms: list[str], stats: dict | None) -> list[dict]:
    if not syms:
        return []
    import patterns as pt
    with con.cursor() as cur:
        cur.execute(f"SELECT {','.join(pt.SELECT_COLS)} FROM patterns WHERE day = %s AND symbol = ANY(%s) ORDER BY formed_at, symbol",
                    (day, syms))
        recs = cur.fetchall()
    out = []
    for rec in recs:
        r = dict(zip(pt.SELECT_COLS, rec))
        for k in ("formed_at", "triggered_at", "failed_at", "abandoned_at", "superseded_at"):
            if r[k] is not None:
                r[k] = r[k].astimezone(IST)
        try:
            v = pattern_view(r, day, stats)
        except Exception:  # noqa: BLE001   one odd row never takes the stock's other patterns with it
            log.exception("pattern %s of %s on %s could not be read", r.get("id"), r.get("symbol"), day)
            continue
        if v:
            out.append(v)
    return out


def _hist(con, day: dt.date, syms: list[str]) -> dict:
    """{symbol: records()} over the HIST_DAYS sessions before `day`; a stock without an alarm is left out. Kept 10 minutes."""
    import alerts as al
    out = {}
    for s in syms:
        key = ("hist", s, day)
        rec = _memo_get(key)
        if rec is None:
            rec = _memo_put(key, records(al.symbol_history(con, s, HIST_DAYS, before=day)), 600)
        if rec:
            out[s] = rec
    return out


def unready(con, day: dt.date, patterns: bool) -> bool:
    """A settled day whose alarms, outcomes or (when asked) patterns are not all stored yet: the route prepares it."""
    import alerts as al
    import patterns as pt
    from core.patterns import detector_hash
    return bool(al.replay_needed(con, day, al.scan_files()) or al.outcomes_needed(con, day)
                or (patterns and pt.patterns_needed(con, day, detector_hash())))


def ready_cached(day: dt.date) -> bool:
    """The day's board is in memory from a view that found it prepared: no need to ask the database again."""
    return _memo_get(("board", day)) is not None


def needs_prepare(con, day: dt.date, now: dt.datetime, *, settled: bool, backfilled: bool, patdone: bool) -> bool:
    """A settled stored session whose alarms, outcomes, patterns or trade rows are not all stored: the route prepares
    it and says `pending`. `backfilled` / `patdone` = the day's Redis marks (tradesdone, patdone). A date that is not
    a stored session (a weekend, a holiday) has nothing to prepare: without this last test its preparation was
    started again on every request, since it never leaves a mark."""
    if not settled or ready_cached(day):
        return False
    if backfilled and not unready(con, day, patterns=not patdone):
        return False
    from core import sessions
    return day in sessions.stored_days(con, now=now)


def _board(con, day: dt.date, now: dt.datetime, settled: bool, keep: bool) -> dict:
    """The day's part that is the same for every stock: the board rows, the columns, the stocks that got an Inside
    open alarm, the number of patterns. A settled day is kept 10 minutes once it is prepared (`keep`), a live day 10 s."""
    import alerts as al
    import alarms as alm
    import inside_open as iop
    import trades as tr
    hit = _memo_get(("board", day)) if settled else _memo_get(("live", day))
    if hit is not None:
        return hit
    at = dt.datetime.combine(day, dt.time(15, 30), IST) if settled else now
    alerts = al.alerts_for_day(con, day)
    body = alm.assemble(day, at, alerts=alerts, trade_rows=tr.rows_for_day(con, day, at), desk_calls=[], deliveries={},
                        board_scans=alm.BOARD_SCANS, scan_sides=alm.scan_sides(), records=alm.records(con), breadth=None,
                        index=None, telegram_on=False, live=not settled, pending=False, patterns_total=0,
                        pattern_origins=alm.pattern_origins(con, day))
    with con.cursor() as cur:               # the patterns that were on the list at some minute
        cur.execute("SELECT count(*) FROM patterns WHERE day = %s AND (abandoned_at IS NULL OR abandoned_at > formed_at) "
                    "AND (superseded_at IS NULL OR superseded_at > formed_at)", (day,))
        n_patterns = int(cur.fetchone()[0])
    val = {"rows": board_rows(body["rows"]), "cols": body["columns"], "n_patterns": n_patterns,
           "fired": {a["symbol"] for a in alerts if (a.get("digest") or {}).get("group") == iop.GROUP}}
    if settled:
        return _memo_put(("board", day), val, 600) if keep else val
    return _memo_put(("live", day), val, 10)


def _why(con, day: dt.date, now: dt.datetime, refs: dict, fired: set, settled: bool) -> dict:
    """{symbol: why the Inside open alarm left it out}, from the page's own funnel; {} before 09:20 or without the scan."""
    import alerts as al
    import inside_open as iop
    try:
        f = iop._funnel_for(con, day, now, refs, {s["name"]: s for s, _ in al.scan_files()}, fired, settled)
    except Exception:  # noqa: BLE001   the funnel is a note on a cell: the page goes on without it
        con.rollback()
        log.exception("inside open funnel for %s failed", day)
        return {}
    return {o["sym"]: o["why"] for o in (f or {}).get("others") or []}


def day_body(con, day: dt.date, symbols: list[str], now: dt.datetime, stats: dict | None = None, pending: bool = False) -> dict:
    """GET /api/watchlist?day=&symbols=: the session for the page to replay (a live day: up to the last stored minute).
    A stock without yesterday's levels or without a bar that day comes back in `missing`."""
    import inside_open as iop
    import replay as rp
    import trades as tr
    settled = rp.day_is_settled(day, now)
    bd = _board(con, day, now, settled, keep=not pending)
    refs = _memo_get(("refs", day))
    if refs is None:
        refs = rp.load_refs(con, day)
        if refs:
            _memo_put(("refs", day), refs, 600)
    ok = lambda r: bool(r) and all((r.get(k) or 0) > 0 for k in ("prev_close", "prev_high", "prev_low"))      # noqa: E731
    known = [s for s in symbols if ok(refs.get(s))]
    bars = _day_bars(con, day, known)
    filled = {s: fill(bars.get(s) or [], refs[s].get("prev_oi") or 0) for s in known}
    have = [s for s in known if filled[s] is not None]
    past = _before(con, day, have)
    stocks = [stock_view(s, refs[s], filled[s], past[s], past[s]["prev"]) for s in have]
    settings = tr.get_settings(con)
    last = iop._last_minute(con, day)
    today = day == now.astimezone(IST).date()
    final = settled or (today and now.astimezone(IST).time() >= dt.time.fromisoformat(settings["flat_by"]))
    why = _why(con, day, now, refs, bd["fired"], settled)
    return assemble(day, symbols=symbols, live=today and not settled and last is not None, final=final, last=last, pending=pending,
                    settings={k: settings[k] for k in iop._SETTINGS}, universe=sorted([s, sector(r)] for s, r in refs.items()),
                    cols=bd["cols"], board=bd["rows"], stocks=stocks, missing=[s for s in symbols if s not in have],
                    patterns=_patterns(con, day, have, stats), why={s: why[s] for s in symbols if s in why},
                    hist=_hist(con, day, have), n_patterns=bd["n_patterns"], list_rev=_list_rev(con))


def tf_body(con, day: dt.date, symbols: list[str], tf: int) -> dict:
    """GET /api/watchlist/bars?day=&symbols=&tf=: the sessions before `day` in candles of `tf` minutes, for the chart's
    15-minute and 75-minute views (the day itself is cut into candles by the page, at its own clock). They come from
    what the day's answer already read for the usual move, so a stock that is on the page costs no new query."""
    days = _sessions_before(con, day)[:TF_SESSIONS[tf]]
    past = _before(con, day, symbols) if symbols else {}
    return {"day": day.isoformat(), "tf": tf, "n": END // tf, **tf_view({s: past.get(s) or {} for s in symbols}, days, tf)}


def days_body(con, now: dt.datetime, done=frozenset()) -> dict:
    """GET /api/watchlist/days: the last CHIPS sessions as chips (alarms and patterns of each), and every stored session.
    `done`: the settled days whose preparation is complete (Redis tradesdone, no prep running). Only such a day's board
    and counts are kept: a preparation stores the alarms first and the trade rows last, and a board read in between
    would stand for ten minutes without sizes, odds and results."""
    from core import sessions
    import replay as rp
    days = sessions.stored_days(con, now=now)
    today = now.astimezone(IST).date()
    chips = []
    for d in days[:CHIPS]:
        settled = rp.day_is_settled(d, now)
        counts = _memo_get(("counts", d)) if settled else None
        if counts is None:
            keep = settled and (ready_cached(d) or (d in done and not unready(con, d, patterns=True)))
            bd = _board(con, d, now, settled, keep=keep)
            counts = {"alarms": len(distinct(bd["rows"])), "patterns": bd["n_patterns"]}
            if keep:
                _memo_put(("counts", d), counts, 3600)
        chips.append({"day": d.isoformat(), "label": day_label(d), "live": d == today and not settled, **counts})
    return {"days": chips, "all": [d.isoformat() for d in days]}
