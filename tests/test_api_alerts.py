import datetime as dt
import pandas as pd
from alerts import ist_day_bounds, merge_live_replay, ensure_replay_alerts, ensure_outcomes, side_levels, SETTLED
from conftest import IST as IST_NAME


def T(hhmm: str) -> dt.datetime:
    h, m = hhmm.split(":")
    return dt.datetime(2026, 10, 16, int(h), int(m), tzinfo=dt.timezone(dt.timedelta(hours=5, minutes=30)))


def test_ist_day_bounds():
    a, b = ist_day_bounds(dt.date(2026, 10, 16))
    assert a.isoformat() == "2026-10-16T00:00:00+05:30" and (b - a) == dt.timedelta(days=1)


def test_merge_live_replay_prefers_live_within_one_minute():
    rows = [{"scan": "s", "symbol": "X", "ts": T("10:05"), "source": "live"},
            {"scan": "s", "symbol": "X", "ts": T("10:06"), "source": "replay"},
            {"scan": "s", "symbol": "X", "ts": T("10:40"), "source": "replay"},
            {"scan": "s", "symbol": "Y", "ts": T("10:06"), "source": "replay"}]
    assert [(r["symbol"], r["ts"]) for r in merge_live_replay(rows)] == [("X", T("10:05")), ("X", T("10:40")), ("Y", T("10:06"))]


class RecordingCursor:
    def __init__(self): self.executed = []
    def execute(self, sql, params=None): self.executed.append(sql)
    def executemany(self, sql, rows): self.executed.append(sql)
    def fetchall(self): return []
    def fetchone(self): return (0,)
    def __enter__(self): return self
    def __exit__(self, *a): return False


class FakeCon:
    def __init__(self): self.cur = RecordingCursor(); self.commits = 0
    def cursor(self): return self.cur
    def commit(self): self.commits += 1


def test_ensure_replay_alerts_skips_open_day():
    con = FakeCon()
    today = dt.date(2026, 10, 19)
    ensure_replay_alerts(con, today, frames={}, refs={}, scans=[], now=dt.datetime.combine(today, dt.time(11, 0), tzinfo=T("09:15").tzinfo))
    assert con.cur.executed == [] and con.commits == 0


def test_ensure_outcomes_skips_open_day():
    con = FakeCon()
    today = dt.date(2026, 10, 19)
    ensure_outcomes(con, today, frames={}, refs={}, scans=[], now=dt.datetime.combine(today, dt.time(11, 0), tzinfo=T("09:15").tzinfo))
    assert con.cur.executed == []


def test_settled_time_is_1535():
    assert SETTLED == dt.time(15, 35)


def test_side_levels_follow_scan_side_not_analysis_direction():
    a = {"dir": 1, "stop": 95.0, "target": 110.0, "S1": 96.0, "S2": 92.0, "R1": 104.0, "R2": 108.0,
         "ob": {"lo": 97.0, "hi": 99.0, "dir": 1}, "price": 100.0}
    assert side_levels(a, "long") == (95.0, 110.0)             # agrees with analysis: keep its levels
    assert side_levels(a, "short") == (104.0, 92.0)            # short: stop max(R1, ob.hi), target S2
    a2 = dict(a, dir=-1, stop=104.0, target=92.0)
    assert side_levels(a2, "long") == (96.0, 108.0)            # long against a bearish analysis: min(S1, ob.lo), R2


class RowsCursor(RecordingCursor):
    def __init__(self, rows): super().__init__(); self.rows = rows
    def fetchall(self): return self.rows


class RowsCon(FakeCon):
    def __init__(self, rows): self.cur = RowsCursor(rows); self.commits = 0


def test_ensure_outcomes_marks_ungradable_rows_null():
    con = RowsCon([(7, T("10:05"), "deleted scan", "X", 100.0, {"tf": "5m"})])
    settled = dt.datetime(2026, 10, 17, 9, 0, tzinfo=T("09:15").tzinfo)
    ensure_outcomes(con, dt.date(2026, 10, 16), frames={"X": object()}, refs={"X": {"prev_close": 1}}, scans=[], now=settled)
    updates = [q for q in con.cur.executed if q.lstrip().startswith("UPDATE")]
    assert len(updates) == 1 and con.commits == 1


def test_ensure_replay_alerts_deletes_rows_of_removed_scans():
    con = RowsCon([("old scan", "abc")])
    settled = dt.datetime(2026, 10, 17, 9, 0, tzinfo=T("09:15").tzinfo)
    ensure_replay_alerts(con, dt.date(2026, 10, 16), frames={"X": object()}, refs={}, scans=[], now=settled)
    assert any(q.lstrip().startswith("DELETE") for q in con.cur.executed)


def test_aggregate_stats_dedups_live_replay_and_tolerates_null():
    from alerts import aggregate_stats
    rows = [
        {"ts": T("10:05"), "scan": "s", "symbol": "X", "source": "live", "outcome": {"hit": "target", "r30": 1.0, "r60": 2.0}},
        {"ts": T("10:05"), "scan": "s", "symbol": "X", "source": "replay", "outcome": {"hit": "target", "r30": 1.0, "r60": 2.0}},
        {"ts": T("11:00"), "scan": "s", "symbol": "Y", "source": "replay", "outcome": {"hit": "stop", "r30": -1.0, "r60": None}},
        {"ts": T("12:00"), "scan": "s", "symbol": "Z", "source": "replay", "outcome": None},
    ]
    st = aggregate_stats(rows)
    assert st == [{"scan": "s", "fires": 3, "hit_rate": 50.0, "avg_r30": 0.0, "avg_r60": 2.0}]


def _scan_dir(tmp_path):
    import json as _json
    (tmp_path / "a_good.json").write_text(_json.dumps({"name": "good", "side": "long", "rules": [], "min_rr": 0}))
    (tmp_path / "b_bad_hours.json").write_text(_json.dumps({"name": "bad hours", "rules": [], "hours": {"from": "11:00", "to": "09:20"}}))
    (tmp_path / "c_bad_rr.json").write_text(_json.dumps({"name": "bad rr", "rules": [], "min_rr": "x"}))
    (tmp_path / "d_not_json.json").write_text("{")
    return tmp_path


def test_scan_files_skips_invalid_scans(tmp_path, monkeypatch, caplog):
    import alerts
    monkeypatch.setattr(alerts, "SCAN_DIR", str(_scan_dir(tmp_path)))
    with caplog.at_level("WARNING", logger="alerts"):
        got = alerts.scan_files()
    assert [s["name"] for s, _ in got] == ["good"]
    assert all(f in caplog.text for f in ("b_bad_hours.json", "c_bad_rr.json", "d_not_json.json"))


def test_scan_hash_covers_the_alert_schema(tmp_path, monkeypatch):
    import alerts
    monkeypatch.setattr(alerts, "SCAN_DIR", str(_scan_dir(tmp_path)))
    h1 = alerts.scan_files()[0][1]
    assert h1 == alerts.scan_files()[0][1]                     # stable for the same build
    monkeypatch.setattr(alerts, "ALERT_SCHEMA", "test-other")
    assert alerts.scan_files()[0][1] != h1                      # a schema bump invalidates every stored replay row


class _Cur:
    def __init__(self, recs): self.recs, self.calls = recs, []
    def execute(self, sql, params=None): self.calls.append((sql, params))
    def fetchall(self): return self.recs
    def __enter__(self): return self
    def __exit__(self, *a): return False


class _Con:
    def __init__(self, recs): self.cur = _Cur(recs)
    def cursor(self): return self.cur


def test_symbol_history_counts_trading_sessions_back_from_before_and_merges_replay_twins():
    import alerts as al
    ist = dt.timezone(dt.timedelta(hours=5, minutes=30))
    now = dt.datetime(2026, 11, 4, 22, 0, tzinfo=ist)                      # a Wednesday
    recs = [(9, dt.datetime(2026, 11, 3, 10, 4, tzinfo=ist), "VWAP reclaim long", "JSWENERGY", 503.35, {"side": "long", "outcome": {"hit": "target"}}, "live"),
            (8, dt.datetime(2026, 11, 3, 10, 4, 30, tzinfo=ist), "VWAP reclaim long", "JSWENERGY", 503.3, {"side": "long"}, "replay"),
            (7, dt.datetime(2026, 11, 2, 15, 15, tzinfo=ist), "PDH break", "JSWENERGY", 511.0, {"side": "short", "story": {"line": 510.85}}, "live")]
    con = _Con(recs)
    rows = al.symbol_history(con, "JSWENERGY", 2, now=now)
    sql, params = con.cur.calls[-1]
    assert "symbol=%s" in sql and params[0] == "JSWENERGY"
    assert params[1] == dt.datetime(2026, 11, 2, 0, 0, tzinfo=ist)           # two sessions back: Tue 3 Nov, Mon 2 Nov
    assert params[2] == dt.datetime(2026, 11, 4, 0, 0, tzinfo=ist)           # strictly before today
    assert [r["id"] for r in rows] == [9, 7]                                 # the replay twin merged away
    assert rows[0]["outcome"] == {"hit": "target"} and rows[1]["story"] == {"line": 510.85} and rows[0]["ts"].startswith("2026-11-03T10:04")
    con2 = _Con([])
    assert al.symbol_history(con2, "X", 5, before=dt.date(2026, 11, 2), now=now) == []
    _, params = con2.cur.calls[-1]
    assert params[1] == dt.datetime(2026, 10, 26, 0, 0, tzinfo=ist)          # five sessions before Mon 2 Nov skip the weekend
    assert params[2] == dt.datetime(2026, 11, 2, 0, 0, tzinfo=ist)


# ---------- digest scans on replay: the same ranks, stars and market lean the engine writes live ----------
class _CaptureCur(RecordingCursor):
    def __init__(self): super().__init__(); self.rows = []
    def executemany(self, sql, rows): self.rows.extend(rows)


class _CaptureCon(FakeCon):
    def __init__(self): self.cur = _CaptureCur(); self.commits = 0


def test_replay_rows_of_a_digest_scan_carry_rank_star_and_the_market_lean():
    import json
    from conftest import ROOT, shaped_day
    shapes = {"AAA": ([0.05, 0.1] + [0.1] * 20, 2500.0), "BBB": ([0.4, 0.5] + [0.5] * 20, 3000.0), "CCC": ([0.2, 0.3] + [0.3] * 20, 2100.0),
              "DDD": ([0.3, 0.4] + [0.4] * 20, 4000.0), "M&M": ([-0.2, -0.3] + [-0.3] * 20, 3400.0), "LOW": ([0.2, 0.3] + [0.3] * 20, 900.0)}
    frames = {s: shaped_day(rel, base=base)[0] for s, (rel, base) in shapes.items()}
    refs = {s: {"prev_close": base, "prev_high": base * 1.01, "prev_low": base * 0.99} for s, (_, base) in shapes.items()}
    scans = [(json.loads((ROOT / "scans" / f"Inside_open_{side}.json").read_text()), f"hash-{side}") for side in ("long", "short")]
    con = _CaptureCon()
    ensure_replay_alerts(con, dt.date(2026, 10, 16), frames, refs, scans, now=T("09:15") + dt.timedelta(days=1))
    rows = {(name, sym): (ts, price, json.loads(payload)) for ts, name, sym, price, payload in con.cur.rows}
    longs = {sym: v for (name, sym), v in rows.items() if name == "Inside open long"}
    assert set(longs) == {"AAA", "BBB", "CCC", "DDD"} and {sym for (name, sym) in rows if name == "Inside open short"} == {"M&M"}
    assert all(ts.strftime("%H:%M") == "09:20" for ts, _, _ in rows.values())
    d = {sym: pl["digest"] for sym, (_, _, pl) in longs.items()}
    assert d["AAA"]["rank"] == 4 and not d["AAA"]["star"] and sum(x["star"] for x in d.values()) == 3
    assert d["AAA"]["of"] == 4 and d["AAA"]["breadth"] == 80.0 and d["AAA"]["market"] == "long" and d["AAA"]["group"] == "Inside open"
    short = rows[("Inside open short", "M&M")][2]
    assert short["digest"]["star"] and short["digest"]["market"] == "long" and short["scan_hash"] == "hash-short"
    pl = longs["BBB"][2]
    assert pl["levels"] == "scan" and pl["stop"] < longs["BBB"][1] < pl["target"] == 3000.0 * 1.01 and pl["outcome"]["hit"] in ("target", "stop", "none")


def test_a_digest_group_is_one_alarm_per_symbol_when_live_and_replay_disagree_on_the_side():
    # live read the 09:19 close (long); the replay reads the 09:20 open and lands on the short side: the live row wins
    dg = {"group": "Inside open"}
    rows = [{"scan": "Inside open long", "symbol": "X", "ts": T("09:20"), "source": "live", "payload": {"digest": dg}},
            {"scan": "Inside open short", "symbol": "X", "ts": T("09:20"), "source": "replay", "payload": {"digest": dg}},
            {"scan": "Inside open short", "symbol": "Y", "ts": T("09:20"), "source": "replay", "payload": {"digest": dg}},
            {"scan": "Inside open long", "symbol": "Z", "ts": T("09:20"), "source": "replay", "digest": dg},          # the recent_alerts shape
            {"scan": "Inside open long", "symbol": "Z", "ts": T("09:20"), "source": "live", "digest": dg},
            {"scan": "PDH fade", "symbol": "X", "ts": T("09:20"), "source": "replay", "payload": {}}]                 # another scan on X is its own alarm
    assert [(r["scan"], r["symbol"], r["source"]) for r in merge_live_replay(rows)] == [
        ("Inside open long", "X", "live"), ("Inside open short", "Y", "replay"), ("Inside open long", "Z", "live"), ("PDH fade", "X", "replay")]


def test_a_digest_scan_has_its_own_hash_salt(tmp_path, monkeypatch):
    import json as _json
    import alerts
    plain = {"name": "plain", "side": "long", "rules": []}
    dig = {"name": "dig", "side": "long", "rules": [], "alert": {"telegram": "digest"}, "digest": {"group": "g"}}
    (tmp_path / "a.json").write_text(_json.dumps(plain)); (tmp_path / "b.json").write_text(_json.dumps(dig))
    monkeypatch.setattr(alerts, "SCAN_DIR", str(tmp_path))
    before = dict((s["name"], h) for s, h in alerts.scan_files())
    monkeypatch.setattr(alerts, "DIGEST_SCHEMA", "test-other")
    after = dict((s["name"], h) for s, h in alerts.scan_files())
    assert after["plain"] == before["plain"] and after["dig"] != before["dig"]       # only the digest scans' replay rows are recomputed


# ---------- a scan that never fired on a day: replay_done marks it replayed ----------
class _MarksCur(RecordingCursor):
    """Answers the two reads apart: the replay rows (scan, hash) and the replay_done marks (scan, hash)."""
    def __init__(self, have, marks): super().__init__(); self.have, self.marks, self.last, self.params = have, marks, "", []
    def execute(self, sql, params=None): self.executed.append(sql); self.params.append(params); self.last = sql
    def fetchall(self): return self.marks if "replay_done" in self.last else self.have


class _MarksCon(FakeCon):
    def __init__(self, have=(), marks=()): self.cur = _MarksCur(list(have), list(marks)); self.commits = 0


def test_replay_needed_reads_a_scan_without_rows_as_done_once_it_is_marked():
    from alerts import replay_needed
    day, scans = dt.date(2026, 10, 16), [({"name": "fired"}, "h1"), ({"name": "quiet"}, "h2")]
    assert replay_needed(_MarksCon([("fired", "h1")], []), day, scans)                        # quiet: no rows, no mark
    assert not replay_needed(_MarksCon([("fired", "h1")], [("quiet", "h2")]), day, scans)    # marked under its hash
    assert replay_needed(_MarksCon([("fired", "h1")], [("quiet", "old")]), day, scans)       # the scan file changed since
    assert replay_needed(_MarksCon([("fired", "old")], [("fired", "h1"), ("quiet", "h2")]), day, scans)   # rows of an old hash always count
    assert replay_needed(_MarksCon([("fired", "h1"), ("fired", "old")], [("quiet", "h2")]), day, scans)
    assert not replay_needed(_MarksCon([], []), day, [])


def test_ensure_replay_alerts_marks_a_scan_that_did_not_fire_and_never_replays_it_twice(monkeypatch):
    import alerts
    from conftest import shaped_day
    calls = []
    monkeypatch.setattr(alerts, "fires", lambda scan, df, ctx, cooldown, prev=None: calls.append(scan["name"]) or [])
    df, _ = shaped_day([0.1] * 22, base=100.0)
    day, settled = dt.date(2026, 10, 16), T("09:15") + dt.timedelta(days=1)
    frames, refs = {"X": df}, {"X": {"prev_close": 100.0, "prev_high": 101.0, "prev_low": 99.0}}
    scans = [({"name": "quiet", "timeframe": "5m", "side": "long"}, "h2")]
    con = _MarksCon([], [])
    ensure_replay_alerts(con, day, frames, refs, scans, now=settled)
    marks = [p for q, p in zip(con.cur.executed, con.cur.params) if "INSERT INTO replay_done" in q]
    assert calls == ["quiet"] and [tuple(p) for p in marks] == [(day, "quiet", "h2")] and con.commits == 1
    con = _MarksCon([], [("quiet", "h2")])                       # the next view of the day: nothing to do
    ensure_replay_alerts(con, day, frames, refs, scans, now=settled)
    assert calls == ["quiet"] and not any("INSERT" in q or "DELETE" in q for q in con.cur.executed)


def test_ensure_replay_alerts_replays_a_marked_scan_again_when_its_file_changed(monkeypatch):
    import alerts
    from conftest import shaped_day
    calls = []
    monkeypatch.setattr(alerts, "fires", lambda scan, df, ctx, cooldown, prev=None: calls.append(scan["name"]) or [])
    df, _ = shaped_day([0.1] * 22, base=100.0)
    con = _MarksCon([], [("quiet", "old")])
    ensure_replay_alerts(con, dt.date(2026, 10, 16), {"X": df}, {"X": {"prev_close": 100.0, "prev_high": 101.0, "prev_low": 99.0}},
                         [({"name": "quiet", "timeframe": "5m", "side": "long"}, "h2")], now=T("09:15") + dt.timedelta(days=1))
    assert calls == ["quiet"] and any("INSERT INTO replay_done" in q for q in con.cur.executed)


def test_ensure_replay_alerts_drops_the_marks_of_scans_that_are_gone():
    # a parked scan's rows go as orphans; its mark must go too, or the scan would read "replayed, no fire" once it is back
    day, settled = dt.date(2026, 10, 16), T("09:15") + dt.timedelta(days=1)
    con = _MarksCon([("parked", "h9")], [("parked", "h9"), ("quiet gone", "h8"), ("kept", "h1")])
    ensure_replay_alerts(con, day, frames={"X": object()}, refs={}, scans=[({"name": "kept", "timeframe": "5m"}, "h1")], now=settled)
    dels = [(q, p) for q, p in zip(con.cur.executed, con.cur.params) if "DELETE FROM replay_done" in q]
    assert len(dels) == 1 and tuple(dels[0][1]) == (day, ["parked", "quiet gone"])
    assert any("DELETE FROM alerts" in q for q in con.cur.executed) and con.commits == 1
