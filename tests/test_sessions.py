"""A stored session is a date on which the probe symbol has at least an hour of one-minute candles inside market hours
(core.sessions, byte copy in engine/sessions.py). Tue 10 Nov 2026 was a market holiday on which the feed delivered one
stray tick: one candle per symbol at 11:22. Every reader that asked "does RELIANCE have a candle on that date" took it
for a session: the day picker, the charts' previous session, the cross-session scans of Wed 11 Nov, the backtests."""
import datetime as dt
import importlib.util
import sys
import types
import pandas as pd
from conftest import ROOT, ProbeDB
from core import sessions

IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
D = dt.date
STORE = {D(2026, 11, 6): 375, D(2026, 11, 9): 375, D(2026, 11, 10): 1, D(2026, 11, 11): 360}
REAL = [D(2026, 11, 11), D(2026, 11, 9), D(2026, 11, 6)]


# ---------- the definition ----------
def test_a_date_with_one_stray_candle_is_not_a_stored_session():
    assert sessions.stored_days(ProbeDB(STORE)) == REAL


def test_an_hour_of_candles_is_a_session_and_a_minute_less_is_not():
    assert sessions.stored_days(ProbeDB({D(2026, 11, 9): 60, D(2026, 11, 10): 59})) == [D(2026, 11, 9)]


def test_the_running_session_is_listed_however_few_candles_it_has():
    db = ProbeDB({**STORE, D(2026, 11, 12): 5})
    at_0920 = dt.datetime(2026, 11, 12, 9, 20, tzinfo=IST)
    assert sessions.stored_days(db, now=at_0920) == [D(2026, 11, 12)] + REAL       # the one-candle day stays out all the same


def test_a_stray_candle_today_is_no_session_once_the_market_has_closed():
    db = ProbeDB({**STORE, D(2026, 11, 12): 1})
    assert sessions.stored_days(db, now=dt.datetime(2026, 11, 12, 15, 30, tzinfo=IST)) == REAL
    assert sessions.stored_days(db) == REAL                                          # no clock: settled dates only


def test_today_is_live_until_the_close_on_the_indian_clock():
    assert sessions.live_day(dt.datetime(2026, 11, 12, 9, 20, tzinfo=IST)) == D(2026, 11, 12)
    assert sessions.live_day(dt.datetime(2026, 11, 12, 15, 29, 59, tzinfo=IST)) == D(2026, 11, 12)
    assert sessions.live_day(dt.datetime(2026, 11, 12, 15, 30, tzinfo=IST)) is None
    assert sessions.live_day(dt.datetime(2026, 11, 11, 20, 0, tzinfo=dt.timezone.utc)) == D(2026, 11, 12)    # 01:30 IST on the 12th


def test_a_limit_counts_sessions_not_dates():
    assert sessions.stored_days(ProbeDB(STORE), limit=2) == REAL[:2]


def test_the_previous_session_skips_the_one_candle_day():
    assert sessions.prev_session(ProbeDB(STORE), D(2026, 11, 11)) == D(2026, 11, 9)


def test_the_previous_session_is_strictly_earlier_and_none_when_nothing_is_stored_before():
    assert sessions.prev_session(ProbeDB(STORE), D(2026, 11, 9)) == D(2026, 11, 6)
    assert sessions.prev_session(ProbeDB(STORE), D(2026, 11, 6)) is None


def test_the_engine_carries_the_same_definition():
    assert (ROOT / "engine" / "sessions.py").read_bytes() == (ROOT / "core" / "sessions.py").read_bytes()


# ---------- the readers ----------
def test_a_cross_session_scan_is_replayed_against_the_last_real_session(monkeypatch):
    import alerts, replay
    monkeypatch.setattr(alerts, "_PREV", {})
    monkeypatch.setattr(replay, "load_day", lambda con, day, upto=None: {"X": day})
    assert alerts.prev_session_frames(ProbeDB(STORE), D(2026, 11, 11)) == {"X": D(2026, 11, 9)}


def _engine(monkeypatch, db, now):
    """engine/main.py loaded from engine/ with its own analytics / rules / notify / sessions; Redis, Postgres and requests are fakes."""
    monkeypatch.setenv("REDIS_URL", "redis://test/0"); monkeypatch.setenv("DATABASE_URL", "postgresql://test")
    fakes = {"redis": types.SimpleNamespace(from_url=lambda *a, **k: None), "psycopg": types.SimpleNamespace(connect=lambda dsn: db),
             "requests": types.SimpleNamespace(post=lambda *a, **k: None)}
    own = ("analytics", "rules", "notify", "sessions")
    saved = {k: sys.modules.get(k) for k in (*own, *fakes)}
    for k in own:
        sys.modules.pop(k, None)
    sys.modules.update(fakes)
    sys.path.insert(0, str(ROOT / "engine"))
    try:
        spec = importlib.util.spec_from_file_location("engine_main_sessions_test", ROOT / "engine" / "main.py")
        m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
    finally:
        sys.path.remove(str(ROOT / "engine"))
        for k, v in saved.items():
            if v is None:
                sys.modules.pop(k, None)
            else:
                sys.modules[k] = v

    class _DT(dt.datetime):
        @classmethod
        def now(cls, tz=None): return now.astimezone(tz) if tz else now
    monkeypatch.setattr(m, "dt", types.SimpleNamespace(datetime=_DT, date=dt.date, time=dt.time, timezone=dt.timezone, timedelta=dt.timedelta))
    return m


def test_the_engine_reads_the_last_real_session_for_its_cross_session_scans(monkeypatch):
    m = _engine(monkeypatch, ProbeDB(STORE), dt.datetime(2026, 11, 11, 9, 16, 5, tzinfo=IST))
    asked = []

    def read_sql(sql, con, params=None):
        asked.append(params)
        ts = pd.date_range(params[0], periods=10, freq="1min")
        return pd.DataFrame({"ts": ts, "symbol": "X", "open": 100.0, "high": 101.0, "low": 99.0, "close": 100.5, "volume": 10, "oi": 0, "delta": 0})
    monkeypatch.setattr(m.pd, "read_sql", read_sql)
    bars = m.prev_session_bars("5m")
    assert [(a.date(), a.strftime("%H:%M"), b.strftime("%H:%M")) for a, b in asked] == [(D(2026, 11, 9), "09:15", "15:31")]
    assert list(bars) == ["X"] and len(bars["X"]) == 2                                # ten minutes of Mon 9 Nov = two 5-minute bars


def test_an_end_of_day_screen_names_the_last_real_close():
    import screens
    db = ProbeDB(STORE, daily=[D(2026, 11, 6), D(2026, 11, 9)])
    at = dt.datetime(2026, 11, 11, 10, 0, tzinfo=IST)
    assert screens.as_of_label(db, {"name": "S"}, D(2026, 11, 11), at) == "close of Mon 09 Nov"


def test_an_end_of_day_screen_follows_the_minute_store_when_the_daily_candles_lag():
    import screens
    db = ProbeDB({**STORE, D(2026, 11, 12): 30}, daily=[D(2026, 11, 6), D(2026, 11, 9)])     # Wed 11 Nov has no daily candle yet
    at = dt.datetime(2026, 11, 12, 9, 45, tzinfo=IST)
    assert screens.as_of_label(db, {"name": "S"}, D(2026, 11, 12), at) == "close of Wed 11 Nov"
    assert screens.as_of_label(ProbeDB({}), {"name": "S"}, D(2026, 11, 12), at) == "previous close"


class _DailyDB(ProbeDB):
    """ProbeDB that also answers the per-symbol daily aggregate of the minute store. `agg`: [(symbol, date, o, h, l, c, v)]."""
    def __init__(self, days, agg):
        super().__init__(days)
        self.agg = agg

    def execute(self, sql, params=None):
        if "GROUP BY symbol, d" not in sql:
            return super().execute(sql, params)
        lo, hi = [p.astimezone(IST).date() for p in params if isinstance(p, dt.datetime)][:2]
        only = next((p for p in params if isinstance(p, (list, tuple, set))), None)
        self._rows = [r for r in self.agg if lo <= r[1] < hi and (only is None or r[1] in only)]


def test_a_screen_builds_no_daily_candle_from_the_one_candle_day():
    import screens
    agg = [("X", D(2026, 11, 10), 100.0, 100.0, 100.0, 100.0, 0), ("X", D(2026, 11, 11), 100.0, 104.0, 99.0, 103.0, 5000)]
    out = screens.recent_days(_DailyDB(STORE, agg), D(2026, 11, 9), D(2026, 11, 12))      # the daily candles end on Mon 9 Nov
    assert list(out["X"].index) == [D(2026, 11, 11)] and out["X"].close.iloc[-1] == 103.0


# ---------- the backtests ----------
def _script(name, monkeypatch, db):
    """scripts/<name>.py loaded on its own, with a psycopg that hands out `db`."""
    undefined = type("UndefinedTable", (Exception,), {})
    monkeypatch.setitem(sys.modules, "psycopg", types.SimpleNamespace(connect=lambda dsn: db, errors=types.SimpleNamespace(UndefinedTable=undefined)))
    monkeypatch.setenv("DATABASE_URL", "postgresql://test")
    spec = importlib.util.spec_from_file_location(f"{name}_sessions_test", ROOT / "scripts" / f"{name}.py")
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
    return m


def test_the_scan_backtest_counts_its_days_in_real_sessions(monkeypatch):
    m = _script("backtest_scan", monkeypatch, None)
    assert m.stored_days(ProbeDB(STORE), 3) == REAL


def test_the_pattern_backtest_never_runs_on_the_one_candle_day(monkeypatch):
    m = _script("backtest_patterns", monkeypatch, ProbeDB({D(2026, 11, 10): 1}))
    ran = []
    monkeypatch.setattr(m, "patterns_for_day", lambda con, day, params: ran.append(day) or [])
    assert m.main(["--days", "5", "--no-write"]) == 0 and ran == []


def test_the_odds_backtest_never_runs_on_the_one_candle_day(monkeypatch, capsys):
    import alerts, live_desk, patterns, trades
    m = _script("backtest_odds", monkeypatch, ProbeDB({D(2026, 11, 10): 1}))
    ran = []
    monkeypatch.setattr(m, "_graded_rows", lambda con, day, *a: ran.append(day) or [])
    monkeypatch.setattr(patterns, "patterns_needed", lambda con, day, det: False)     # what the old probe went on to call
    monkeypatch.setattr(trades, "get_settings", lambda con: {})
    monkeypatch.setattr(live_desk, "setup_stats", lambda con, now: ({}, {}))
    monkeypatch.setattr(alerts, "scan_files", lambda: [])
    assert m.main(["--days", "5"]) == 1 and ran == []
    assert "no stored days older than today" in capsys.readouterr().out
