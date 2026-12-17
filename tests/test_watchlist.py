# tests/test_watchlist.py: the Watchlist page's data, assembled from hand-built rows (no DB, no Redis).
import datetime as dt
import json
import pytest
import alarms
import watchlist as wl

IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
DAY = dt.date(2026, 12, 11)
SIDES = {"PDH break": "short", "PDL break": "long", "PDH fade": "short", "PDL fade": "long", "PDL 10:05 short": "short",
         "B0101": "long", "Inside open long": "long", "Inside open short": "short"}
SETTINGS = {"capital": 500000, "max_loss": 2000, "day_loss": 6000, "max_trades": 5, "position_cap": 0.6,
            "product": "intraday", "flat_by": "15:20"}


def T(hhmm, day=DAY):
    h, m = hhmm.split(":")[:2]
    return dt.datetime(day.year, day.month, day.day, int(h), int(m), tzinfo=IST)


def alert(id, scan, sym, side, hhmm, price, stop=None, target=None, source="replay", digest=None, story=None):
    return {"id": id, "ts": T(hhmm).isoformat(), "scan": scan, "symbol": sym, "price": price, "tf": "5m", "source": source,
            "side": side, "stop": stop, "target": target, "outcome": None, "story": story, "digest": digest}


def trade(ref, sym, side, hhmm, entry, stop, target, source="alert", outcome=None, odds=None, shares=13, label=None):
    return {"id": 1, "day": DAY.isoformat(), "ts": T(hhmm).isoformat(), "ref": ref, "symbol": sym, "side": side, "source": source,
            "entry": entry, "stop": stop, "target": target, "target2": None, "rr": round(abs(target - entry) / abs(entry - stop), 2),
            "odds": odds, "size": {"shares": shares, "risk_inr": round(shares * abs(entry - stop), 2)}, "gate": "PASS",
            "gate_reason": None, "outcome": outcome, "paper": None, "label": label}


def settled(hit, px, hhmm):
    return {"r15": None, "r30": None, "r60": None, "hit": hit, "exit_px": px, "pnl_inr": 0.0, "settled_at": T(hhmm).isoformat()}


def board(alerts, trades, origins=None):
    """The Alarms board's own rows, so these tests break when its row shape moves."""
    return alarms.assemble(DAY, T("15:30"), alerts=alerts, trade_rows=trades, desk_calls=[], deliveries={},
                           board_scans=alarms.DEFAULT_SCANS, scan_sides=SIDES, records={"pdh_fade": {"text": "54 % hit · n 520"}},
                           breadth=None, index=None, telegram_on=False, live=False, pending=False, patterns_total=0,
                           pattern_origins=origins or {})


# ---------- the usual move ----------
def test_legs_are_the_biggest_rise_and_the_biggest_fall_inside_the_day():
    o = [100, 101, 103, 106, 104, 100]
    c = [101, 103, 106, 104, 100, 99]
    h, l = [max(a, b) for a, b in zip(o, c)], [min(a, b) for a, b in zip(o, c)]
    up, dn = wl.legs(o, h, l, c)
    assert up == pytest.approx(6.0)                          # the low of 100 to the later high of 106
    assert dn == pytest.approx((1 - 99 / 106) * 100)         # the high of 106 to the later low of 99


def test_legs_count_a_move_inside_one_bar_only_when_the_bar_closed_that_way():
    up, dn = wl.legs([100], [101.5], [99.5], [101])
    assert up == pytest.approx((101.5 / 99.5 - 1) * 100) and dn == 0
    up, dn = wl.legs([101], [101.5], [99.5], [100])
    assert up == 0 and dn == pytest.approx((1 - 99.5 / 101.5) * 100)


def test_legs_take_a_freak_print_at_the_candle_bodies():
    up, dn = wl.legs([100], [102], [95], [101])              # a wick to 95: by the wicks 7.4 %, by the bodies 1 %
    assert up == pytest.approx(1.0) and dn == 0


def test_usual_is_the_average_of_the_last_twenty_sessions():
    u = wl.usual([(1.0 + i * 0.1, 2.0) for i in range(25)])  # oldest first
    assert u["U"] == pytest.approx(2.45) and u["F"] == pytest.approx(2.0)
    assert len(u["hu"]) == 20 and u["hu"][0] == 1.5 and u["hu"][-1] == 3.4 and u["hd"] == [2.0] * 20


def test_usual_needs_twenty_sessions():
    assert wl.usual([(1.0, 1.0)] * 19) == {"U": None, "F": None, "hu": [], "hd": []}


# ---------- one stock's session ----------
def test_fill_makes_375_slots_and_a_missing_minute_is_a_flat_bar_at_the_last_close():
    bars = [(0, 100, 101, 99, 100.5, 10, 1000), (1, 100.5, 102, 100, 101.5, 20, 1010), (3, 101, 103, 101, 102, 5, 1020)]
    f = wl.fill(bars, 1000)
    assert [len(f[k]) for k in ("o", "h", "l", "c", "v", "oi")] == [375] * 6
    assert (f["o"][2], f["h"][2], f["l"][2], f["c"][2], f["v"][2]) == (101.5, 101.5, 101.5, 101.5, 0)
    assert (f["o"][374], f["c"][374], f["v"][374]) == (102, 102, 0)
    assert f["oi"][:5] == [0, 100, 100, 200, 200]            # against yesterday's OI in 0.01 %; a missing minute keeps the last
    assert (f["n"], f["last"]) == (3, 3)


def test_fill_starts_a_late_stock_at_its_first_close_and_ignores_minutes_outside_the_session():
    f = wl.fill([(2, 50, 51, 49, 50.5, 7, 0), (375, 60, 60, 60, 60, 1, 0), (-3, 40, 40, 40, 40, 1, 0)], 0)
    assert f["o"][0] == f["c"][1] == 50.5 and f["v"][0] == 0 and f["c"][374] == 50.5
    assert f["oi"] == [0] * 375 and (f["n"], f["last"]) == (1, 2)


def test_fill_without_a_bar_is_none():
    assert wl.fill([], 1000) is None and wl.fill([(400, 1, 1, 1, 1, 1, 1)], 1000) is None


def test_prev5_is_the_session_as_75_five_minute_bars_high_low_close():
    f = wl.fill([(m, 100 + m, 101 + m, 99 + m, 100.5 + m, 1, 0) for m in range(375)], 0)
    p = wl.prev5(f)
    assert len(p) == 75 and p[0] == [105.0, 99.0, 104.5] and p[74] == [475.0, 469.0, 474.5]


def test_stock_view_carries_yesterdays_levels_the_usual_move_and_the_bars():
    f = wl.fill([(0, 100, 101, 99, 100.5, 10, 1000)], 1000)
    ref = {"prev_close": 99.5, "prev_high": 102.0, "prev_low": 97.25, "prev_oi": 1000, "avg_vol_1m": 1234.56, "sector": "AUTO"}
    v = wl.stock_view("FORCEMOT", ref, f, {"U": 3.1234, "F": 2.9876, "hu": [3.0] * 20, "hd": [2.9] * 20}, [[1, 1, 1]])
    assert (v["s"], v["sec"], v["pc"], v["ph"], v["pl"], v["av"], v["poi"]) == ("FORCEMOT", "AUTO", 99.5, 102.0, 97.25, 1234.6, 1000)
    assert (v["U"], v["F"], len(v["hu"]), len(v["hd"])) == (3.123, 2.988, 20, 20)
    assert v["c"][0] == 100.5 and len(v["c"]) == 375 and v["prev"] == [[1, 1, 1]] and (v["n"], v["last"]) == (1, 0)


def test_a_stock_the_sector_map_does_not_know_has_no_sector():
    assert wl.sector({"sector": "OTHERS"}) == "" and wl.sector({"sector": None}) == "" and wl.sector({"sector": "IT"}) == "IT"


# ---------- the board's rows ----------
ODDS = {"mc": {"target_pct": 61.0, "stop_pct": 29.0, "none_pct": 10.0, "sessions": 60}, "verdict": "edge",
        "past": {"target": 1, "stop": 1, "none": 1, "last": [["2026-12-08", "none", 300], ["2026-12-09", "target", 45], ["2026-12-10", "stop", 20]]}}


def test_board_rows_are_the_alarms_rows_in_the_pages_short_shape():
    a = alert(7, "PDH fade", "FORCEMOT", "short", "10:15", 18250.0, 18400.0, 17990.0, source="live")
    t = trade("alert:7", "FORCEMOT", "short", "10:15", 18250.0, 18400.0, 17990.0, odds=ODDS, outcome=settled("target", 17990.0, "11:42"))
    assert wl.board_rows(board([a], [t])["rows"]) == [
        {"ref": "alert:7", "col": "pdh_fade", "m": 60, "s": "FORCEMOT", "side": "short", "setup": "PDH fade", "origin": "live",
         "px": 18250.0, "stop": 18400.0, "tgt": 17990.0, "rr": 1.73, "odds": [61.0, 29.0, "edge"], "past": ["n", "t", "s"],
         "sh": 13, "risk": 1950.0, "gate": "PASS", "hit": "target", "x": 147, "xp": 17990.0, "story": None,
         "star": False, "rank": None, "of": None, "mkt": None}]


def test_board_rows_keep_a_break_note_without_levels_and_an_open_trade_without_a_result():
    note = alert(3, "PDH break", "FORCEMOT", "short", "09:50", 18300.0, story={"line": 18280.0, "break_at": "09:50", "run_px": 18420.0, "run_pct": 0.8})
    io = alert(4, "Inside open long", "TCS", "long", "09:20", 3200.0, 3180.0, 3260.0,
               digest={"group": "Inside open", "strength": 0.4, "rank": 2, "of": 27, "star": True, "breadth": 61.0, "market": "long"})
    rows = {r["ref"]: r for r in wl.board_rows(board([note, io], [trade("alert:4", "TCS", "long", "09:20", 3200.0, 3180.0, 3260.0)])["rows"])}
    n, i = rows["alert:3"], rows["alert:4"]
    assert (n["col"], n["m"], n["stop"], n["tgt"], n["odds"], n["hit"], n["x"], n["story"]["run_px"]) == ("pdh_brk", 35, None, None, None, None, None, 18420.0)
    assert (i["col"], i["m"], i["star"], i["rank"], i["of"], i["mkt"], i["hit"], i["x"], i["xp"]) == ("io_long", 5, True, 2, 27, "with", None, None, None)


def test_a_trade_closed_at_flat_by_reads_none_and_a_pattern_row_keeps_its_ref():
    p = trade("pattern:FORCEMOT|double_bottom|10:05", "FORCEMOT", "long", "10:40", 18100.0, 18000.0, 18300.0, source="pattern",
              outcome=settled("none", 18150.0, "15:20"), label="Double bottom")
    r, = wl.board_rows(board([], [p], {"pattern:FORCEMOT|double_bottom|10:05": "replay"})["rows"])
    assert (r["ref"], r["col"], r["setup"], r["origin"], r["hit"], r["x"], r["xp"]) == (
        "pattern:FORCEMOT|double_bottom|10:05", "pat", "Double bottom", "replay", "none", 365, 18150.0)


def R(s, col, m, origin="replay", ref=None):
    return {"ref": ref or f"{s}{col}{m}{origin}", "s": s, "col": col, "m": m, "origin": origin}


def test_distinct_drops_the_replay_copy_of_an_alarm_that_rang_live():
    rows = [R("A", "pdh_brk", 35, "replay"), R("A", "pdh_brk", 36, "live"),        # the live note rang a minute late: one alarm
            R("A", "pdh_fade", 60, "replay"), R("A", "pdh_fade", 64, "live"),      # four minutes apart: two alarms
            R("B", "pdh_brk", 36, "replay"),                                       # another stock
            R("A", "pat", 36, "replay"), R("A", "pat", 37, "live")]                # pattern rows are never merged
    assert [r["ref"] for r in wl.distinct(rows)] == ["Apdh_brk36live", "Apdh_fade60replay", "Apdh_fade64live", "Bpdh_brk36replay",
                                                    "Apat36replay", "Apat37live"]


# ---------- patterns ----------
FACTS = {"target1": 110.0, "day_pct_p2": -1.5, "oi_p1": 100, "oi_p2": 90, "vol_ratio_p2": 2.0, "vol_ratio_trigger": 1.0,
         "vwap_ok_formed": True, "vwap_ok_trigger": True, "vol_ratio_pat_trigger": 2.0, "delta_trigger": 5.0}
STATS = {"double_bottom": {"decided": 100, "hit_rate": 50.0, "hit_rate_t1": 66.0,
                           "by_score": {">=5": {"decided": 40, "hit_rate": 60.0, "hit_rate_t1": 71.0},
                                        "<5": {"decided": 60, "hit_rate": 43.0, "hit_rate_t1": 62.0}}}}


def pat(formed="10:00", trig=None, failed=None, abandoned=None, superseded=None, facts=None, points=None, id=11):
    t = lambda x: T(x) if x else None                        # noqa: E731
    return {"id": id, "day": DAY, "symbol": "AAA", "kind": "double_bottom", "tf": "5m", "side": "long", "formed_at": T(formed),
            "triggered_at": t(trig), "failed_at": t(failed), "abandoned_at": t(abandoned), "superseded_at": t(superseded),
            "neckline": 105.0, "entry": 105.4 if trig else None, "stop": 100.0, "target": 112.0,
            "points": points if points is not None else [{"ts": T("09:40").isoformat(), "price": 100.2, "kind": "low"},
                                                         {"ts": T("09:55").isoformat(), "price": 100.4, "kind": "low"}],
            "checks": [], "score": 0, "outcome": {"hit": "target", "hit_t1": "target"}, "facts": {**FACTS, **(facts or {})},
            "source": "replay", "detector": "x"}


def test_a_patterns_lifecycle_comes_from_its_own_timestamps():
    v = wl.pattern_view(pat(trig="10:30", failed="10:45"), DAY, STATS)
    assert v["st"] == [[45, "forming"], [75, "triggered"], [90, "failed"]]
    assert (v["id"], v["s"], v["kind"], v["side"], v["f"], v["t"]) == (11, "AAA", "double_bottom", "long", 45, 75)
    assert (v["neck"], v["entry"], v["stop"], v["t1"], v["t2"]) == (105.0, 105.4, 100.0, 110.0, 112.0)
    assert v["pts"] == [[25, 100.2], [40, 100.4]]
    assert "outcome" not in v and "hit1" not in v               # how it ended is the page's to find, bar by bar


def test_a_pattern_carries_its_score_and_record_for_each_state_it_was_in():
    v = wl.pattern_view(pat(trig="10:30"), DAY, STATS)
    assert v["by"]["forming"] == {"score": 4, "conf": 66.0, "n": 100, "own": False}      # forming: the kind's whole record
    assert v["by"]["triggered"] == {"score": 5, "conf": 71.0, "n": 40, "own": True}      # triggered: its score bucket
    assert wl.pattern_view(pat(), DAY, None)["by"]["forming"] == {"score": 4, "conf": None, "n": None, "own": False}


def test_a_pattern_that_is_abandoned_or_replaced_leaves_the_list_at_that_minute():
    assert wl.pattern_view(pat(abandoned="11:00"), DAY, STATS)["st"] == [[45, "forming"], [105, "gone"]]
    assert wl.pattern_view(pat(trig="10:30", superseded="12:00"), DAY, STATS)["st"] == [[45, "forming"], [75, "triggered"], [165, "gone"]]


def test_a_pattern_that_was_never_on_the_list_is_left_out():
    assert wl.pattern_view(pat(superseded="10:00"), DAY, STATS) is None


def test_a_retest_reads_retest_until_its_clock_runs_out():
    v = wl.pattern_view(pat(facts={"retest_until": T("10:20").isoformat()}), DAY, STATS)
    assert v["st"] == [[45, "retest"], [65, "forming"]]


def test_a_patterns_points_from_the_session_before_are_left_out():
    yesterday = dt.datetime(2026, 12, 10, 15, 10, tzinfo=IST).isoformat()
    v = wl.pattern_view(pat(points=[{"ts": yesterday, "price": 99.0}, {"ts": T("09:40").isoformat(), "price": 100.2}]), DAY, STATS)
    assert v["pts"] == [[25, 100.2]]


# ---------- a stock's own record ----------
def H(scan, day, hhmm, hit=None, source="replay"):
    ts = dt.datetime(2026, 12, day, int(hhmm[:2]), int(hhmm[3:]), tzinfo=IST)
    return {"id": 1, "ts": ts.isoformat(), "scan": scan, "symbol": "AAA", "price": 100.0, "tf": "5m", "source": source,
            "side": "short", "stop": None, "target": None, "outcome": {"hit": hit} if hit else None, "story": None}


def test_records_count_each_systems_alarms_and_how_they_ended():
    rows = [H("PDH fade", 1, "10:15", "target"), H("PDH fade", 2, "11:00", "stop"), H("PDH fade", 3, "12:00", "none"),
            H("B0101", 4, "09:16")]
    assert wl.records(rows) == {"PDH fade": [3, 1, 1, 1], "B0101": [1, 0, 0, 0]}


def test_records_of_a_break_are_its_days_and_the_days_a_fade_followed():
    rows = [H("PDH break", 1, "09:50"), H("PDH break", 2, "10:30"), H("PDH break", 4, "13:00"),
            H("PDH fade", 1, "10:15", "target"), H("PDH fade", 2, "11:00", "stop"), H("PDL break", 3, "09:40")]
    rec = wl.records(rows)
    assert rec["PDH break"] == [3, 2] and rec["PDL break"] == [1, 0] and rec["PDH fade"] == [2, 1, 1, 0]


def test_records_count_a_late_live_alarm_and_its_replay_copy_once():
    rows = [H("PDH fade", 1, "10:15", "target", "replay"), H("PDH fade", 1, "10:16", "target", "live"),
            H("PDH fade", 1, "10:25", "stop", "replay")]
    assert wl.records(rows) == {"PDH fade": [2, 1, 1, 0]}


# ---------- the request ----------
def test_parse_symbols_upper_cases_drops_repeats_and_keeps_the_order():
    assert wl.parse_symbols(" m&m, forcemot ,,TCS,tcs,BAJAJ-AUTO ") == ["M&M", "FORCEMOT", "TCS", "BAJAJ-AUTO"]
    assert wl.parse_symbols("") == [] and wl.parse_symbols(None) == []


def test_parse_symbols_refuses_what_is_not_a_symbol_and_too_many():
    with pytest.raises(ValueError, match="symbols"):
        wl.parse_symbols("TCS,DROP TABLE")
    with pytest.raises(ValueError, match="symbols"):
        wl.parse_symbols(",".join(f"S{i}" for i in range(wl.MAX_SYMBOLS + 1)))


def test_day_label():
    assert wl.day_label(dt.date(2026, 12, 11)) == "Fri 11 Dec" and wl.day_label(dt.date(2026, 12, 1)) == "Tue 1 Dec"


def test_assemble_gives_the_asked_stocks_their_rows_and_the_whole_boards_latest_alarms():
    rows = [R("FORCEMOT", "pdh_brk", 35), R("FORCEMOT", "pdh_fade", 60), R("TCS", "io_long", 5), R("TCS", "io_long", 6, "live"),
            R("SBIN", "pat", 80)]
    cols = [{"key": "pdh_fade", "name": "PDH fade", "sub": "short · first 5m close back below", "side": "short", "scan": "PDH fade",
             "record": {"text": "54 % hit · n 520", "n": 520}, "badge": None}]
    stock = {"s": "FORCEMOT", "n": 375, "last": 374}
    b = wl.assemble(DAY, symbols=["FORCEMOT", "ZZZ"], live=False, final=True, last=374, pending=False, settings=SETTINGS,
                    universe=[["FORCEMOT", "AUTO"], ["TCS", "IT"]], cols=cols, board=rows, stocks=[stock], missing=["ZZZ"],
                    patterns=[{"id": 1, "s": "FORCEMOT"}], why={"FORCEMOT": "opened above PDH"}, hist={"FORCEMOT": {"PDH fade": [1, 1, 0, 0]}},
                    n_patterns=480, list_rev=7)
    assert (b["day"], b["label"], b["live"], b["final"], b["last"], b["pending"]) == ("2026-12-11", "Fri 11 Dec", False, True, 374, False)
    assert (b["fire"], b["flat"], b["flat_by"], b["settings"]["max_loss"], b["list_rev"]) == (5, 365, "15:20", 2000, 7)
    assert b["cols"] == [{"key": "pdh_fade", "name": "PDH fade", "sub": "short · first 5m close back below", "rec": "54 % hit · n 520"}]
    assert [r["ref"] for r in b["rows"]] == ["FORCEMOTpdh_brk35replay", "FORCEMOTpdh_fade60replay"]      # only the asked stocks
    assert b["recent"] == [[6, "TCS"], [60, "FORCEMOT"], [80, "SBIN"]]      # the whole board, no break notes, one row an alarm
    assert b["counts"] == {"alarms": 4, "patterns": 480}
    assert (b["stocks"], b["missing"], b["pats"], b["why"], b["hist"]) == ([stock], ["ZZZ"], [{"id": 1, "s": "FORCEMOT"}],
                                                                           {"FORCEMOT": "opened above PDH"}, {"FORCEMOT": {"PDH fade": [1, 1, 0, 0]}})
    assert b["universe"] == [["FORCEMOT", "AUTO"], ["TCS", "IT"]]


# ---------- the saved list ----------
KNOWN = {"M&M", "FORCEMOT", "TCS", "SBIN"}
L0 = [{"s": "FORCEMOT", "on": True}, {"s": "TCS", "on": False}]


def test_add_puts_a_new_stock_first_and_shows_a_saved_one_where_it_is():
    assert wl.apply_op(L0, {"op": "add", "s": "m&m"}, KNOWN) == [{"s": "M&M", "on": True}] + L0
    assert wl.apply_op(L0, {"op": "add", "s": "TCS"}, KNOWN) == [{"s": "FORCEMOT", "on": True}, {"s": "TCS", "on": True}]
    assert L0[1]["on"] is False                               # the list handed in is never changed


def test_remove_show_hide_and_all():
    assert wl.apply_op(L0, {"op": "remove", "s": "FORCEMOT"}, KNOWN) == [{"s": "TCS", "on": False}]
    assert wl.apply_op(L0, {"op": "hide", "s": "FORCEMOT"}, KNOWN) == [{"s": "FORCEMOT", "on": False}, {"s": "TCS", "on": False}]
    assert wl.apply_op(L0, {"op": "show", "s": "TCS"}, KNOWN) == [{"s": "FORCEMOT", "on": True}, {"s": "TCS", "on": True}]
    assert wl.apply_op(L0, {"op": "all", "on": False}, KNOWN) == [{"s": "FORCEMOT", "on": False}, {"s": "TCS", "on": False}]
    assert wl.apply_op(L0, {"op": "remove", "s": "SBIN"}, KNOWN) == L0      # not on the list: nothing to do


def test_a_stock_that_left_the_fo_list_can_still_be_hidden_or_removed():
    old = [{"s": "GONE", "on": True}]
    assert wl.apply_op(old, {"op": "hide", "s": "GONE"}, KNOWN) == [{"s": "GONE", "on": False}]
    assert wl.apply_op(old, {"op": "remove", "s": "GONE"}, KNOWN) == []


def test_seed_fills_a_list_that_was_never_set_and_only_that():
    seed = {"op": "seed", "items": [{"s": "tcs", "on": True}, {"s": "NOPE", "on": True}, {"s": "TCS", "on": False}, {"s": "SBIN"}]}
    assert wl.apply_op([], seed, KNOWN, unset=True) == [{"s": "TCS", "on": True}, {"s": "SBIN", "on": True}]
    assert wl.apply_op(L0, seed, KNOWN, unset=False) == L0
    assert wl.apply_op([], seed, KNOWN, unset=False) == []     # emptied by hand: it stays empty


def test_the_list_refuses_an_unknown_stock_a_bad_op_and_a_list_that_is_too_long():
    with pytest.raises(ValueError, match="s: "):
        wl.apply_op(L0, {"op": "add", "s": "NOPE"}, KNOWN)
    with pytest.raises(ValueError, match="s: "):
        wl.apply_op(L0, {"op": "add"}, KNOWN)
    with pytest.raises(ValueError, match="op: "):
        wl.apply_op(L0, {"op": "shuffle"}, KNOWN)
    with pytest.raises(ValueError, match="on: "):
        wl.apply_op(L0, {"op": "all", "on": "yes"}, KNOWN)
    full = [{"s": f"S{i}", "on": True} for i in range(wl.MAX_SYMBOLS)]
    with pytest.raises(ValueError, match="list is full"):
        wl.apply_op(full, {"op": "add", "s": "TCS"}, KNOWN)


# ---------- what a stock did before the day ----------
def rising(pct, n=375):
    """A session of flat one-minute bars climbing `pct` percent from 100: (minute, o, h, l, c)."""
    return [(m, *(4 * [100 * (1 + pct / 100 * m / (n - 1))])) for m in range(n)]


def test_before_reads_the_usual_move_from_the_sessions_that_hold_enough_bars():
    days = [dt.date(2026, 11, 30) - dt.timedelta(days=i) for i in range(21)]          # newest first, as the loader has them
    by_day = {d: rising(2.0) for d in days}
    by_day[days[5]] = rising(10.0, n=150)                                             # a thin session: it says nothing
    by_day[days[0]] = [(m, 2 * o, 2 * h, 2 * l, 2 * c) for m, o, h, l, c in rising(2.0)]      # yesterday traded at twice the price
    b = wl.before(by_day, days)
    assert b["U"] == pytest.approx(2.0) and b["F"] == 0 and b["hu"] == [2.0] * 20 and b["hd"] == [0.0] * 20
    top = 200 * (1 + 0.02 * 4 / 374)
    assert len(b["prev"]) == 75 and b["prev"][0] == pytest.approx([top, 200.0, top])      # yesterday's first five minutes: high, low, close


def test_before_without_twenty_usable_sessions_has_no_usual_move_but_still_yesterday():
    days = [dt.date(2026, 11, 30) - dt.timedelta(days=i) for i in range(20)]
    by_day = {d: rising(2.0) for d in days}
    by_day[days[3]] = rising(2.0, n=199)
    b = wl.before(by_day, days)
    assert (b["U"], b["F"], b["hu"], b["hd"]) == (None, None, [], []) and len(b["prev"]) == 75


def test_before_of_a_stock_with_no_history_is_empty():
    assert wl.before({}, []) == {"U": None, "F": None, "hu": [], "hd": [], "prev": []}
    assert wl.before({}, [dt.date(2026, 11, 30)])["prev"] == []                       # it did not trade yesterday


def test_before_skips_a_session_with_a_price_of_zero():
    days = [dt.date(2026, 11, 30) - dt.timedelta(days=i) for i in range(21)]
    by_day = {d: rising(2.0) for d in days}
    by_day[days[7]] = [(m, 0.0, 0.0, 0.0, 0.0) for m in range(375)]
    assert wl.before(by_day, days)["hu"] == [2.0] * 20


# ---------- the saved list in the database ----------
class ListDB:
    """The two tables the saved list touches, connection and cursor in one."""
    def __init__(self, known, row=None):
        self.known, self.row, self._rows, self.log = set(known), row, [], []

    def cursor(self): return self
    def rollback(self): pass
    def __enter__(self): return self
    def __exit__(self, *a): return False
    def fetchone(self): return self._rows[0] if self._rows else None
    def fetchall(self): return list(self._rows)

    def execute(self, sql, args=()):
        self.log.append(sql.split(" ")[0] + " " + ("lock" if "pg_advisory_xact_lock" in sql else "watchlist" if "watchlist" in sql else "instruments"))
        if "pg_advisory_xact_lock" in sql:
            self._rows = [(None,)]
        elif sql.startswith("SELECT items, rev FROM watchlist"):
            self._rows = [self.row] if self.row else []
        elif sql.startswith("SELECT rev FROM watchlist"):
            self._rows = [(self.row[1],)] if self.row else []
        elif sql.startswith("SELECT symbol FROM instruments"):
            self._rows = [(s,) for s in sorted(self.known)]
        elif sql.startswith("INSERT INTO watchlist"):
            self.row, self._rows = (json.loads(args[1]), args[2]), []
        else:
            raise AssertionError(sql)


def test_a_list_that_was_never_saved_reads_empty_and_unset():
    assert wl.get_list(ListDB(KNOWN)) == {"items": [], "rev": 0, "set": False}


def test_the_first_seed_sets_the_list_and_a_second_one_changes_nothing():
    db = ListDB(KNOWN)
    assert wl.save_list(db, {"op": "seed", "items": [{"s": "TCS"}, {"s": "SBIN", "on": False}]}) == {
        "items": [{"s": "TCS", "on": True}, {"s": "SBIN", "on": False}], "rev": 1, "set": True}
    assert wl.save_list(db, {"op": "seed", "items": [{"s": "M&M"}]})["items"] == [{"s": "TCS", "on": True}, {"s": "SBIN", "on": False}]
    assert wl.get_list(db) == {"items": [{"s": "TCS", "on": True}, {"s": "SBIN", "on": False}], "rev": 1, "set": True}


def test_a_seed_with_nothing_usable_still_sets_the_list_so_it_stays_empty():
    db = ListDB(KNOWN)
    assert wl.save_list(db, {"op": "seed", "items": [{"s": "NOPE"}]}) == {"items": [], "rev": 1, "set": True}
    assert wl.save_list(db, {"op": "seed", "items": [{"s": "TCS"}]})["items"] == []


def test_a_change_moves_the_revision_and_a_change_of_nothing_writes_nothing():
    db = ListDB(KNOWN, row=([{"s": "TCS", "on": True}], 4))
    assert wl.save_list(db, {"op": "add", "s": "sbin"}) == {"items": [{"s": "SBIN", "on": True}, {"s": "TCS", "on": True}], "rev": 5, "set": True}
    db.log.clear()
    assert wl.save_list(db, {"op": "remove", "s": "M&M"})["rev"] == 5 and "INSERT watchlist" not in db.log
    assert db.log[0] == "SELECT lock"                          # two browsers take turns: the lock comes before the read
    assert wl._list_rev(db) == 5


def test_a_change_of_nothing_on_a_list_never_saved_leaves_it_unset():
    db = ListDB(KNOWN)
    assert wl.save_list(db, {"op": "hide", "s": "TCS"}) == {"items": [], "rev": 0, "set": False} and db.row is None


def test_a_refused_change_writes_nothing():
    db = ListDB(KNOWN, row=([{"s": "TCS", "on": True}], 4))
    with pytest.raises(ValueError, match="s: NOPE"):
        wl.save_list(db, {"op": "add", "s": "NOPE"})
    assert db.row == ([{"s": "TCS", "on": True}], 4)


def test_the_revision_of_a_list_never_saved_is_zero_and_unreadable_is_none():
    assert wl._list_rev(ListDB(KNOWN)) == 0

    class Broken(ListDB):
        def execute(self, sql, args=()):
            raise RuntimeError("relation \"watchlist\" does not exist")
    assert wl._list_rev(Broken(KNOWN)) is None


# ---------- what the routes decide: is a day ready, may its board be kept ----------
@pytest.fixture
def memo():
    wl._MEMO.clear()
    yield wl._MEMO
    wl._MEMO.clear()


NOW = dt.datetime(2026, 12, 13, 20, 0, tzinfo=IST)          # a Sunday evening: Fri 11 Dec is the newest session
SESSIONS = [dt.date(2026, 12, 11), dt.date(2026, 12, 10), dt.date(2026, 12, 9)]


def _stored(monkeypatch, days=SESSIONS):
    monkeypatch.setattr("core.sessions.stored_days", lambda con, now=None, limit=None: list(days))


def test_a_settled_session_that_is_not_prepared_needs_preparing(monkeypatch, memo):
    _stored(monkeypatch)
    monkeypatch.setattr(wl, "unready", lambda con, day, patterns: True)
    assert wl.needs_prepare(None, DAY, NOW, settled=True, backfilled=True, patdone=True) is True


def test_a_session_without_its_trade_rows_needs_preparing_even_when_the_alarms_are_stored(monkeypatch, memo):
    _stored(monkeypatch)
    monkeypatch.setattr(wl, "unready", lambda con, day, patterns: False)
    assert wl.needs_prepare(None, DAY, NOW, settled=True, backfilled=False, patdone=True) is True


def test_a_prepared_session_a_running_one_and_one_already_in_memory_need_nothing(monkeypatch, memo):
    _stored(monkeypatch)
    asked = []
    monkeypatch.setattr(wl, "unready", lambda con, day, patterns: asked.append(patterns) or False)
    assert wl.needs_prepare(None, DAY, NOW, settled=True, backfilled=True, patdone=False) is False
    assert asked == [True]                                   # the patterns are asked about when their mark is missing
    monkeypatch.setattr(wl, "unready", lambda con, day, patterns: True)
    assert wl.needs_prepare(None, DAY, NOW, settled=False, backfilled=False, patdone=False) is False
    wl._memo_put(("board", DAY), {"rows": []}, 600)
    assert wl.needs_prepare(None, DAY, NOW, settled=True, backfilled=False, patdone=False) is False


def test_a_date_that_is_not_a_stored_session_is_never_prepared(monkeypatch, memo):
    """A Saturday or a holiday has nothing to prepare: without this the route started a preparation on every request."""
    _stored(monkeypatch)
    monkeypatch.setattr(wl, "unready", lambda con, day, patterns: True)
    assert wl.needs_prepare(None, dt.date(2026, 12, 12), NOW, settled=True, backfilled=False, patdone=False) is False


def _days_fakes(monkeypatch, unready=False):
    calls = []
    _stored(monkeypatch)
    monkeypatch.setattr("replay.day_is_settled", lambda d, now: True)
    monkeypatch.setattr(wl, "unready", lambda con, day, patterns: unready)

    def board(con, day, now, settled, keep):
        calls.append((day, keep))
        return {"rows": [{"ref": "alert:1", "s": "TCS", "col": "pdh_fade", "m": 20, "origin": "live"}], "n_patterns": 3}
    monkeypatch.setattr(wl, "_board", board)
    return calls


def test_the_chips_keep_a_days_board_only_once_its_preparation_is_complete(monkeypatch, memo):
    """The alarms are stored before the trade rows: a board read in between must not be kept as the day's board."""
    calls = _days_fakes(monkeypatch)
    out = wl.days_body(None, NOW, done={SESSIONS[0]})
    assert [c["day"] for c in out["days"]] == [d.isoformat() for d in SESSIONS] and out["all"] == [d.isoformat() for d in SESSIONS]
    assert out["days"][0] == {"day": "2026-12-11", "label": "Fri 11 Dec", "live": False, "alarms": 1, "patterns": 3}
    assert calls == [(SESSIONS[0], True), (SESSIONS[1], False), (SESSIONS[2], False)]
    calls.clear()
    wl.days_body(None, NOW, done={SESSIONS[0]})
    assert calls == [(SESSIONS[1], False), (SESSIONS[2], False)]       # the complete day's counts are kept, the others read again


def test_the_chips_do_not_keep_a_complete_day_whose_rows_are_not_all_stored(monkeypatch, memo):
    calls = _days_fakes(monkeypatch, unready=True)
    wl.days_body(None, NOW, done=set(SESSIONS))
    assert calls == [(d, False) for d in SESSIONS]


def test_the_chips_without_a_word_about_the_preparations_keep_nothing(monkeypatch, memo):
    calls = _days_fakes(monkeypatch)
    wl.days_body(None, NOW)
    assert calls == [(d, False) for d in SESSIONS]


# ---------- the history read ----------
class BarsDB:
    """candles_1m for the history read: remembers how many stocks each query asked for."""
    def __init__(self):
        self.asked = []

    def cursor(self): return self
    def __enter__(self): return self
    def __exit__(self, *a): return False
    def fetchall(self): return []

    def execute(self, sql, args=()):
        assert "FROM candles_1m" in sql
        self.asked.append(list(args[0]))


def test_the_history_of_a_long_list_is_read_a_few_stocks_at_a_time_and_then_kept(monkeypatch, memo):
    """Sixty stocks over thirty sessions are 675,000 one-minute rows: read in one go they held a few hundred MB."""
    monkeypatch.setattr(wl, "_sessions_before", lambda con, day: [dt.date(2026, 12, 10), dt.date(2026, 12, 9)])
    syms = [f"S{i:02d}" for i in range(23)]
    db = BarsDB()
    out = wl._before(db, DAY, syms)
    assert sorted(out) == syms and all(out[s]["U"] is None and out[s]["prev"] == [] for s in syms)
    assert [len(a) for a in db.asked] == [10, 10, 3] and sum(db.asked, []) == syms
    db.asked.clear()
    assert sorted(wl._before(db, DAY, syms + ["NEW"])) == sorted(syms + ["NEW"])
    assert db.asked == [["NEW"]]


# ---------- earlier sessions in bigger candles: the chart's 15-minute and 75-minute views ----------
def test_buckets_cut_a_session_into_candles_from_0915():
    bars = [(m, 100 + m, 101 + m, 99 + m, 100.5 + m, 10) for m in range(375)]
    b = wl.buckets(bars, 15)
    assert len(b) == 25
    assert b[0] == [100, 115, 99, 114.5, 150]          # the open of 09:15, the highest high, the lowest low, the close of 09:29, the volume added up
    assert b[24] == [460, 475, 459, 474.5, 150]        # 15:15 to 15:30
    b75 = wl.buckets(bars, 75)
    assert len(b75) == 5 and b75[1] == [175, 250, 174, 249.5, 750]      # 10:30 to 11:45


def test_buckets_leave_a_candle_without_a_stored_minute_empty():
    bars = [(m, 50, 51, 49, 50, 5) for m in range(360)]               # a backfilled day: Kite's equity minute bars end 15:14
    b = wl.buckets(bars, 15)
    assert b[23] == [50, 51, 49, 50, 75] and b[24] is None
    assert wl.buckets(bars, 75)[4] == [50, 51, 49, 50, 300]           # 14:15 to 15:14: the sixty minutes that are stored
    assert wl.buckets([], 75) == [None] * 5


def test_buckets_go_by_the_minute_not_by_the_order_of_the_rows_and_do_without_a_volume():
    bars = [(20, 12, 13, 11, 12.5), (-3, 1, 1, 1, 1), (15, 10, 11, 9, 10.5), (375, 99, 99, 99, 99)]
    b = wl.buckets(bars, 15)
    assert b[0] is None and b[1] == [10, 13, 9, 12.5, 0] and b[24] is None


def test_parse_tf_takes_the_two_sizes_that_show_earlier_sessions():
    assert wl.parse_tf("15") == 15 and wl.parse_tf(75) == 75
    for bad in ("", "5", "30", "abc", None, "15.5"):
        with pytest.raises(ValueError, match="tf"):
            wl.parse_tf(bad)


def flat(px, vol=7):
    return [(m, px, px + 1, px - 1, px, vol) for m in range(375)]


def test_before_tf_keeps_the_last_4_sessions_in_15_minute_candles_and_the_last_19_in_75_minute_ones():
    days = [DAY - dt.timedelta(days=i) for i in range(1, 26)]                 # 25 sessions, newest first
    by_day = {d: flat(100 + i) for i, d in enumerate(days)}
    tf = wl.before_tf(by_day, days)
    assert sorted(tf[15]) == sorted(d.isoformat() for d in days[:4])
    assert sorted(tf[75]) == sorted(d.isoformat() for d in days[:19])
    assert tf[15][days[0].isoformat()][0] == [100, 101, 99, 100, 105] and len(tf[15][days[0].isoformat()]) == 25
    assert tf[75][days[18].isoformat()][4] == [118, 119, 117, 118, 525] and len(tf[75][days[18].isoformat()]) == 5


def test_before_tf_leaves_out_a_session_without_a_bar_and_one_with_a_price_of_zero():
    days = [DAY - dt.timedelta(days=i) for i in range(1, 4)]
    by_day = {days[0]: flat(100), days[2]: [(m, 0.0, 0.0, 0.0, 0.0, 0) for m in range(375)]}
    tf = wl.before_tf(by_day, days)
    assert list(tf[15]) == [days[0].isoformat()] and list(tf[75]) == [days[0].isoformat()]
    assert wl.before_tf({}, []) == {15: {}, 75: {}}


def test_the_chart_answer_lines_every_stock_up_on_the_same_sessions_oldest_first():
    d1, d2, d3 = (DAY - dt.timedelta(days=i) for i in (1, 2, 3))             # d1 = the session just before the day
    a1, a2, a3, b1 = ([[float(k), k + 1.0, k - 1.0, float(k), 5]] * 25 for k in (11, 12, 13, 21))
    past = {"AAA": {"tf": {15: {d1.isoformat(): a1, d2.isoformat(): a2, d3.isoformat(): a3}}},
            "BBB": {"tf": {15: {d1.isoformat(): b1}}},
            "CCC": {"tf": {15: {}}}, "OLD": {"U": None}}
    v = wl.tf_view(past, [d1, d2, d3], 15)
    assert v["sessions"] == [d3.isoformat(), d2.isoformat(), d1.isoformat()]
    assert v["bars"]["AAA"] == a3 + a2 + a1
    assert v["bars"]["BBB"] == [None] * 50 + b1                              # no bar in the two older sessions: empty candles keep its place
    assert sorted(v["bars"]) == ["AAA", "BBB"] and v["missing"] == ["CCC", "OLD"]


def test_the_chart_answer_holds_only_the_sessions_of_its_size(monkeypatch, memo):
    days = [DAY - dt.timedelta(days=i) for i in range(1, 31)]
    monkeypatch.setattr(wl, "_sessions_before", lambda con, day: days)
    monkeypatch.setattr(wl, "_before", lambda con, day, syms: {s: {"tf": wl.before_tf({d: flat(200) for d in days}, days)} for s in syms})
    b = wl.tf_body(None, DAY, ["AAA", "BBB"], 75)
    assert (b["day"], b["tf"], b["n"]) == ("2026-12-11", 75, 5)
    assert b["sessions"] == [d.isoformat() for d in reversed(days[:19])] and len(b["bars"]["AAA"]) == 95 and b["missing"] == []
    b = wl.tf_body(None, DAY, ["AAA"], 15)
    assert (b["n"], len(b["sessions"]), len(b["bars"]["AAA"])) == (25, 4, 100)
    assert wl.tf_body(None, DAY, [], 15)["bars"] == {}


class RowsDB(BarsDB):
    """candles_1m with rows: the history read must ask for the volume, and gets it."""
    def __init__(self, rows):
        super().__init__()
        self.rows = rows

    def fetchall(self): return list(self.rows)

    def execute(self, sql, args=()):
        assert "volume" in sql
        super().execute(sql, args)


def test_the_history_read_keeps_the_bigger_candles_with_their_volume(monkeypatch, memo):
    prev = dt.date(2026, 12, 10)
    monkeypatch.setattr(wl, "_sessions_before", lambda con, day: [prev])
    rows = [("AAA", T("09:15", prev) + dt.timedelta(minutes=m), 100.0, 101.0, 99.0, 100.0, 20) for m in range(375)]
    out = wl._before(RowsDB(rows), DAY, ["AAA"])
    assert out["AAA"]["tf"][75][prev.isoformat()][0] == [100.0, 101.0, 99.0, 100.0, 1500]
    assert len(out["AAA"]["prev"]) == 75 and out["AAA"]["U"] is None        # what the day's own answer reads is still there
