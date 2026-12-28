"""analyse(): the per-symbol analytics row behind the ranking, the Watch rows and the desk. Its hardest input is a
session's first minute: the as-of view (core.asof.view_at) is one flat bar with no volume, and a number in the row that
is not finite there is a 500 on /api/replay (the API's JSON encoder refuses NaN)."""
import math, pathlib
import pandas as pd
from core.analytics import analyse
from conftest import IST

ROOT = pathlib.Path(__file__).resolve().parents[1]

REF = {"prev_close": 99.0, "prev_high": 101.0, "prev_low": 97.0, "prev_oi": 990_000, "avg_vol_1m": 2500, "sector": "IT"}


def frame(*bars) -> pd.DataFrame:
    """bars: (open, high, low, close, volume), one minute apart from 09:15."""
    ts = pd.date_range("2026-10-16 09:15", periods=len(bars), freq="1min", tz=IST)
    return pd.DataFrame([{"ts": t, "open": o, "high": h, "low": lo, "close": c, "volume": v, "oi": 1_000_000, "delta": 0}
                         for t, (o, h, lo, c, v) in zip(ts, bars)])


def test_vwap_is_volume_weighted_and_a_forming_stub_adds_nothing():
    # typical prices 10 and 12 on 100 and 300 shares, then the flat stub of the next minute (no volume yet)
    a = analyse("X", frame((10, 11, 9, 10, 100), (11, 13, 11, 12, 300), (12, 12, 12, 12, 0)), REF)
    assert a["vwap"] == 11.5                                   # (10 × 100 + 12 × 300) / 400
    assert a["price"] == 12.0 and a["above_vwap"] is True


def test_first_minute_stub_has_its_price_as_vwap():
    a = analyse("X", frame((100, 100, 100, 100, 0)), REF)      # 09:15 as of 09:15: nothing has traded yet
    assert a["vwap"] == 100.0                                  # the only price seen, never NaN
    assert a["above_vwap"] is False
    assert [k for k, v in a.items() if isinstance(v, float) and not math.isfinite(v)] == []


def test_the_engine_carries_the_same_analytics():
    # the engine image holds engine/ only: a fix made in core alone would leave the live ranking on the old formula
    assert (ROOT / "engine" / "analytics.py").read_bytes() == (ROOT / "core" / "analytics.py").read_bytes()
