"""The record of the Practice tab: one row per finished practice session, as the page's engine (web/practice.js) wrote it.

The page replays a stored session by hand and grades the trades itself; the server only keeps the result, so the
record is the same in every browser. `validate` refuses what the page could not show again; nothing here places an
order or touches the live tables.
"""
import datetime as dt
import json
import math
import re

MAX_BYTES = 262144          # one session as JSON
MAX_TRADES = 200
LIST_LIMIT = 200            # sessions the page loads: the newest
LAST_MINUTE = 375           # 15:30, in minutes from 09:15
REASONS = ("target", "stop", "manual", "flat")
_ID = re.compile(r"^[A-Za-z0-9_-]{1,40}$")


def _num(x) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def _minute(x, lo: int = 0) -> bool:
    return isinstance(x, int) and not isinstance(x, bool) and lo <= x <= LAST_MINUTE


def _stamp(x) -> dt.datetime | None:
    """An ISO timestamp as the browser writes it (2026-12-05T10:40:00.000Z), timezone-aware; None when it is not one."""
    if not isinstance(x, str):
        return None
    try:
        t = dt.datetime.fromisoformat(x.replace("Z", "+00:00"))
    except ValueError:
        return None
    return t if t.tzinfo else None


def _trade(t, where: str) -> None:
    if not isinstance(t, dict):
        raise ValueError(f"{where} must be an object")
    if not (isinstance(t.get("sym"), str) and 1 <= len(t["sym"]) <= 20):
        raise ValueError(f"{where}.sym must be a symbol")
    if t.get("side") not in ("long", "short"):
        raise ValueError(f"{where}.side must be long or short")
    for k in ("shares", "entry", "exit"):
        if not (_num(t.get(k)) and t[k] > 0):
            raise ValueError(f"{where}.{k} must be a number above 0")
    if not _minute(t.get("entryM")):
        raise ValueError(f"{where}.entryM must be a minute from 0 to {LAST_MINUTE}")
    if not _minute(t.get("exitM"), t["entryM"]):
        raise ValueError(f"{where}.exitM must be a minute from entryM to {LAST_MINUTE}")
    if t.get("reason") not in REASONS:
        raise ValueError(f"{where}.reason must be one of {', '.join(REASONS)}")
    for k in ("gross", "net"):
        if not _num(t.get(k)):
            raise ValueError(f"{where}.{k} must be a number")
    if not (_num(t.get("cost")) and t["cost"] >= 0):
        raise ValueError(f"{where}.cost must be a number, 0 or more")
    if t.get("r") is not None and not _num(t["r"]):
        raise ValueError(f"{where}.r must be a number or null")


def validate(body, today: dt.date) -> dict:
    """A finished session as it is stored: {id, day, startedAt, endedAt, endM, settings, trades}. ValueError names the field."""
    if not isinstance(body, dict):
        raise ValueError("session must be an object")
    if not (isinstance(body.get("id"), str) and _ID.match(body["id"])):
        raise ValueError("id must be 1 to 40 letters, digits, - or _")
    try:
        day = dt.date.fromisoformat(body.get("day"))
    except (TypeError, ValueError):
        raise ValueError("day must be YYYY-MM-DD") from None
    if day > today:
        raise ValueError("day is in the future")
    for k in ("startedAt", "endedAt"):
        if _stamp(body.get(k)) is None:
            raise ValueError(f"{k} must be a timestamp with its timezone")
    if not _minute(body.get("endM")):
        raise ValueError(f"endM must be a minute from 0 to {LAST_MINUTE}")
    if not isinstance(body.get("settings"), dict):
        raise ValueError("settings must be an object")
    trades = body.get("trades")
    if not isinstance(trades, list):
        raise ValueError("trades must be a list")
    if len(trades) > MAX_TRADES:
        raise ValueError(f"trades must be at most {MAX_TRADES}")
    for i, t in enumerate(trades):
        _trade(t, f"trades[{i}]")
    rec = {"id": body["id"], "day": day.isoformat(), "startedAt": body["startedAt"], "endedAt": body["endedAt"], "endM": body["endM"],
           "settings": body["settings"], "trades": trades}
    try:
        size = len(json.dumps(rec, allow_nan=False))
    except ValueError:
        raise ValueError("session holds a value that is not a number (NaN or Infinity)") from None
    if size > MAX_BYTES:
        raise ValueError("session is too large")
    return rec


def save(con, rec: dict) -> None:
    """Store a validated session; the same id again replaces the row (a retry after a lost answer)."""
    with con.cursor() as cur:
        cur.execute("INSERT INTO practice_sessions(id, day, ended_at, body) VALUES(%s,%s,%s,%s::jsonb) "
                    "ON CONFLICT (id) DO UPDATE SET day=EXCLUDED.day, ended_at=EXCLUDED.ended_at, body=EXCLUDED.body, saved_at=now()",
                    (rec["id"], dt.date.fromisoformat(rec["day"]), _stamp(rec["endedAt"]), json.dumps(rec, allow_nan=False)))


def sessions(con, limit: int = LIST_LIMIT) -> list[dict]:
    """The stored sessions, the last finished first."""
    with con.cursor() as cur:
        cur.execute("SELECT body FROM practice_sessions ORDER BY ended_at DESC, id DESC LIMIT %s", (limit,))
        return [r[0] for r in cur.fetchall()]
