import datetime as dt
import pandas as pd
from watch import watch_row, rank_fields
from conftest import synthetic_day, strict_json, IST


def test_watch_row_has_analytics_rank_and_spark():
    d = synthetic_day(seed=2)
    ref = {"prev_close": 100.0, "prev_high": 101.5, "prev_low": 98.5, "prev_oi": 1_000_000, "avg_vol_1m": 2000, "sector": "IT"}
    snap = {"bulls": [{"symbol": "X", "rank": 7, "pctile": 96.7, "conv": 97, "score": 61.2, "side_rank": 3, "picked": True}], "bears": []}
    r = watch_row(d, ref, "X", snap, 500)
    assert r["symbol"] == "X" and r["rank"] == 7 and r["picked"] is True and r["lot_size"] == 500
    assert len(r["spark"]) == 60 and r["spark"][-1] == round(float(d.close.iloc[-1]), 2) and r["n_min"] == len(d)
    assert "vwap" in r and "oi_label" in r and r["prev_high"] == 101.5 and r["spark_from"] == "14:30"
    assert len(r["bars5"]) == 24 and r["bars5"][-1]["t"] == "15:25" and set(r["bars5"][0]) == {"t", "o", "h", "l", "c", "v"}
    assert all(b["h"] >= max(b["o"], b["c"]) and b["l"] <= min(b["o"], b["c"]) for b in r["bars5"])
    assert rank_fields(snap, "Y") == {} and watch_row(d, None, "X", snap, 500) is None and watch_row(d.iloc[0:0], ref, "X", snap, 500) is None


def test_watch_row_of_a_stock_that_has_not_traded_is_strict_json():
    # A stored first bar without volume (a halted stock, the stray candle of a holiday): the row still carries a VWAP.
    d = pd.DataFrame([{"ts": pd.Timestamp("2026-10-16 09:15", tz=IST), "open": 100.0, "high": 100.0, "low": 100.0, "close": 100.0,
                       "volume": 0, "oi": 1_000_000, "delta": 0}])
    ref = {"prev_close": 99.0, "prev_high": 101.0, "prev_low": 97.0, "prev_oi": 990_000, "avg_vol_1m": 2500, "sector": "IT"}
    r = watch_row(d, ref, "X", None, 500)
    strict_json(r)
    assert (r["price"], r["vwap"], r["n_min"], r["spark"]) == (100.0, 100.0, 1, [100.0])
    assert r["bars5"] == [{"t": "09:15", "o": 100.0, "h": 100.0, "l": 100.0, "c": 100.0, "v": 0}]
