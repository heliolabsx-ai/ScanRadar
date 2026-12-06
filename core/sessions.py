"""Which stored dates are sessions: one definition for every reader.

A date is a stored session when the probe symbol has at least MIN_BARS one-minute candles between the open and the
close (the rule the Practice tab applies in the page: ScanPractice.playable). "The probe has a candle on that date" is
not enough: on Tue 10 Nov 2026, a market holiday that NSE_HOLIDAYS did not list, the feed delivered one stray tick, one
candle per symbol at 11:22, and the date became a session for the day picker, the charts' previous session, the
screens and the cross-session scans of the next morning. Today's date is exempt until the close: at 09:20 it holds
five candles and is the session that matters most.

engine/sessions.py is a byte copy (the engine image holds engine/ only): change both, tests/test_sessions.py compares them.
"""
import datetime as dt

IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
PROBE = "RELIANCE"                               # the symbol whose candles say a session exists
OPEN, CLOSE = dt.time(9, 15), dt.time(15, 30)
MIN_BARS = 60                                    # an hour of one-minute candles

_SQL = ("SELECT (ts AT TIME ZONE 'Asia/Kolkata')::date AS d, count(*) FROM candles_1m "
        "WHERE symbol = %(probe)s AND (ts AT TIME ZONE 'Asia/Kolkata')::time >= %(open)s "
        "AND (ts AT TIME ZONE 'Asia/Kolkata')::time < %(close)s{before} GROUP BY 1 ORDER BY 1 DESC")


def counts(con, before: dt.datetime | None = None) -> list[tuple[dt.date, int]]:
    """(date, the probe's one-minute candles inside market hours) for every stored date, newest first.
    `before`: only the candles earlier than that moment."""
    params = {"probe": PROBE, "open": OPEN, "close": CLOSE}
    if before is not None:
        params["before"] = before
    with con.cursor() as cur:
        cur.execute(_SQL.format(before=" AND ts < %(before)s" if before is not None else ""), params)
        return [(d, int(n)) for d, n in cur.fetchall()]


def live_day(now: dt.datetime) -> dt.date | None:
    """Today's date until the close, None from then on: the one date that is a session whatever it holds so far."""
    n = now.astimezone(IST)
    return n.date() if n.time() < CLOSE else None


def stored_days(con, now: dt.datetime | None = None, limit: int | None = None) -> list[dt.date]:
    """The stored sessions, newest first. `now`: the clock, which lets the running session in (the day picker);
    without it only the dates that already hold MIN_BARS candles count. `limit` counts sessions, not dates."""
    live = live_day(now) if now is not None else None
    days = [d for d, n in counts(con) if n >= MIN_BARS or d == live]
    return days if limit is None else days[:limit]


def prev_session(con, day: dt.date) -> dt.date | None:
    """The last stored session strictly before `day`, None when there is none."""
    for d, n in counts(con, before=dt.datetime.combine(day, dt.time(0), IST)):
        if n >= MIN_BARS:
            return d
    return None
