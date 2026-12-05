# tests/test_practice.py: the record of the Practice tab (api/practice.py)
import datetime as dt, json
import pytest
import practice

TODAY = dt.date(2026, 12, 5)


def trade(**over):
    t = {"id": "mgk3x9ab-1", "sym": "RELIANCE", "side": "long", "shares": 30, "entry": 1300.0, "entryM": 12, "stop0": 1290.0, "stop": 1290.0,
         "target": 1320.0, "exit": 1320.0, "exitM": 48, "reason": "target", "gross": 600.0, "cost": 39.0, "net": 561.0, "r": 1.87, "pct": 1.54,
         "mfe": 20.0, "mae": 3.0, "from": {"setup": "PDL fade", "at": "09:25", "ref": "alert:7"}, "broke": None, "edits": [],
         "after": {"bestR": 2.4, "bestM": 200, "endR": 1.1, "held": None}}
    t.update(over)
    return t


def session(**over):
    s = {"id": "mgk3x9ab", "day": "2026-11-27", "startedAt": "2026-12-05T10:00:00.000Z", "endedAt": "2026-12-05T10:40:00.000Z", "endM": 365,
         "settings": {"capital": 67250, "max_loss": 1000, "day_loss": 3000, "max_trades": 5, "position_cap": 0.6, "product": "intraday", "flat_by": "15:20"},
         "trades": [trade()]}
    s.update(over)
    return s


class Cur:
    def __init__(self, rows): self.rows, self.executed = rows, []
    def execute(self, sql, params=None): self.executed.append((sql, params))
    def fetchall(self): return self.rows
    def __enter__(self): return self
    def __exit__(self, *a): return False


class Con:
    def __init__(self, rows=()): self.cur = Cur(list(rows))
    def cursor(self): return self.cur


def test_validate_keeps_the_record_and_drops_what_only_the_running_page_needs():
    rec = practice.validate(session(t=365, done=True, flatM=365, costPct=0.1, review=True, sym="RELIANCE"), TODAY)
    assert set(rec) == {"id", "day", "startedAt", "endedAt", "endM", "settings", "trades"}
    assert rec["id"] == "mgk3x9ab" and rec["day"] == "2026-11-27" and rec["endM"] == 365
    assert rec["trades"][0]["after"]["bestR"] == 2.4 and rec["trades"][0]["from"]["ref"] == "alert:7"


def test_validate_accepts_a_session_without_trades_and_a_trade_without_a_target():
    assert practice.validate(session(trades=[]), TODAY)["trades"] == []
    assert practice.validate(session(trades=[trade(target=None, r=None)]), TODAY)["trades"][0]["target"] is None


@pytest.mark.parametrize("over, field", [
    ({"id": ""}, "id"), ({"id": "a b"}, "id"), ({"id": "x" * 41}, "id"), ({"id": 7}, "id"),
    ({"day": "27-11-2026"}, "day"), ({"day": "2026-12-06"}, "day"), ({"day": None}, "day"),
    ({"endedAt": "yesterday"}, "endedAt"), ({"startedAt": 5}, "startedAt"),
    ({"endM": -1}, "endM"), ({"endM": 376}, "endM"), ({"endM": 12.5}, "endM"), ({"endM": True}, "endM"),
    ({"settings": []}, "settings"), ({"trades": {}}, "trades"), ({"trades": [7]}, "trades[0]"),
])
def test_validate_names_the_field_it_refuses(over, field):
    with pytest.raises(ValueError) as e:
        practice.validate(session(**over), TODAY)
    assert str(e.value).startswith(field + " ")


@pytest.mark.parametrize("over, field", [
    ({"sym": ""}, "sym"), ({"sym": "X" * 21}, "sym"), ({"side": "buy"}, "side"), ({"shares": 0}, "shares"), ({"shares": "30"}, "shares"),
    ({"entry": 0}, "entry"), ({"entry": float("nan")}, "entry"), ({"exit": None}, "exit"), ({"entryM": 400}, "entryM"),
    ({"exitM": 11}, "exitM"), ({"reason": "luck"}, "reason"), ({"net": None}, "net"), ({"gross": "x"}, "gross"), ({"cost": -1}, "cost"),
    ({"r": "2R"}, "r"), ({"shares": True}, "shares"),
])
def test_validate_refuses_a_trade_the_page_could_not_show(over, field):
    with pytest.raises(ValueError) as e:
        practice.validate(session(trades=[trade(), trade(**over)]), TODAY)
    assert str(e.value).startswith(f"trades[1].{field} ")


def test_validate_refuses_what_is_not_a_session():
    for bad in (None, [], "x", 3):
        with pytest.raises(ValueError):
            practice.validate(bad, TODAY)
    with pytest.raises(ValueError, match="^trades "):
        practice.validate(session(trades=[trade()] * (practice.MAX_TRADES + 1)), TODAY)
    with pytest.raises(ValueError, match="too large"):
        practice.validate(session(settings={"note": "x" * practice.MAX_BYTES}), TODAY)


def test_save_upserts_by_the_session_id():
    con, rec = Con(), practice.validate(session(), TODAY)
    practice.save(con, rec)
    (sql, params), = con.cur.executed
    assert "INSERT INTO practice_sessions" in sql and "ON CONFLICT (id) DO UPDATE" in sql
    assert params[0] == "mgk3x9ab" and params[1] == dt.date(2026, 11, 27)
    assert params[2] == dt.datetime(2026, 12, 5, 10, 40, tzinfo=dt.timezone.utc) and json.loads(params[3]) == rec


def test_sessions_are_listed_newest_first_as_they_were_saved():
    a, b = practice.validate(session(id="b"), TODAY), practice.validate(session(id="a"), TODAY)
    con = Con([(a,), (b,)])
    assert practice.sessions(con) == [a, b]
    sql, params = con.cur.executed[0]
    assert "ORDER BY ended_at DESC" in sql and tuple(params) == (practice.LIST_LIMIT,)
    practice.sessions(con, 5)
    assert tuple(con.cur.executed[1][1]) == (5,)
