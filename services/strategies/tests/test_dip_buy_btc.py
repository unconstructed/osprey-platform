import json

from osprey_strategies.dip_buy_btc import SPEC, decide, state_holding

from .series import bars, ramp, upto

DAY = 288  # 5-minute bars in 24 hours


def walk(closes: list[float], settings: dict | None = None, state: dict | None = None):
    """Call decide after every bar; return {bar index: Decision} for the bars that changed something."""
    state = {} if state is None else state
    history = {"BTC": bars(closes)}
    out = {}
    for n in range(1, len(closes) + 1):
        h, now = upto(history, n)
        d = decide(h, settings or {}, state, now)
        if d is not None:
            out[n - 1] = d
    return out, state


def test_waits_in_cash_then_buys_the_dip():
    closes = [60_000.0] * DAY + ramp(60_000.0, (6, 57_960.0))  # -3.4%
    out, state = walk(closes)
    assert out[0].targets == {"BTC": 0.0}
    assert out[0].reason == "Starting position: all cash, waiting for BTC to fall 3% from its 24-hour high"
    (i, d), = [(i, d) for i, d in out.items() if i > 0]
    assert i == DAY + 5  # the fall reaches 3% on the last bar only
    assert d.targets == {"BTC": 0.5}
    assert d.reason == "BTC fell 3.4% from its 24-hour high of $60,000, so it bought BTC with 50% of the money"
    assert state["in_position"] and state["entry_price"] == 57_960.0


def test_take_profit():
    closes = [100.0] * DAY + [96.0] + ramp(96.0, (10, 99.0))
    out, state = walk(closes)
    buys = [d for d in out.values() if d.targets["BTC"] > 0]
    sells = [(i, d) for i, d in out.items() if i > DAY and d.targets["BTC"] == 0]
    assert len(buys) == 1
    (i, d), = sells
    assert closes[i] >= 96.0 * 1.03 > closes[i - 1]
    assert d.reason.startswith("BTC rose 3.1% since the buy at $96, so it took the profit")
    assert not state["in_position"]


def test_stop_loss_then_no_buy_straight_back():
    closes = [100.0] * DAY + [96.0, 95.0, 93.0] + [93.0] * 24
    out, _ = walk(closes, {"stopLossPct": 3})
    assert out[DAY].targets == {"BTC": 0.5}
    assert out[DAY + 2].targets == {"BTC": 0.0}
    assert out[DAY + 2].reason == "BTC fell 3.1% since the buy at $96, so the stop-loss sold it"
    assert max(out) == DAY + 2  # still far below the old high, but it waits for a fresh fall


def test_fresh_fall_after_a_sell_buys_again():
    closes = [100.0] * DAY + [96.0, 93.0] + [93.0] * 6 + [90.0]
    out, _ = walk(closes, {"stopLossPct": 3})
    assert out[DAY + 8].targets == {"BTC": 0.5}
    assert out[DAY + 8].reason.startswith("BTC fell 3.2% from its 24-hour high of $93")


def once(closes: list[float], settings: dict | None = None):
    """One first call with the whole series as history."""
    h, now = upto({"BTC": bars(closes)}, len(closes))
    return decide(h, settings or {}, {}, now)


def test_old_high_outside_lookback_is_ignored():
    closes = [100.0] * 12 + [96.0] * (7 * 12)  # the 100 high is 7 hours old
    d = once(closes, {"lookbackHours": 6})
    assert d is not None and d.targets == {"BTC": 0.0}
    d = once(closes, {"lookbackHours": 24})
    assert d is not None and d.targets == {"BTC": 0.5}


def test_look_back_can_be_any_length_up_to_90_days():
    spec = SPEC
    look = next(s for s in spec.settings if s.key == "lookbackHours")
    assert (look.default, look.max, spec.history_hours) == (24, 90 * 24, 90 * 24)
    closes = [100.0] + [96.0] * (90 * DAY - 1)  # the high is 90 days old
    assert once(closes, {"lookbackHours": 90 * 24}).targets == {"BTC": 0.5}
    assert once(closes, {"lookbackHours": 89 * 24}).targets == {"BTC": 0.0}


def test_buy_share_is_capped_by_the_balanced_level():
    out, _ = walk([100.0] * 12 + [95.0], {"buySharePct": 75})
    assert out[12].targets == {"BTC": 0.7}
    assert out[12].reason.endswith("so it bought BTC with 70% of the money")


def test_first_call_during_a_dip_buys_at_once():
    d = once([100.0] * 12 + [95.0])
    assert d is not None and d.targets == {"BTC": 0.5}
    assert d.reason == ("Starting position: BTC fell 5.0% from its 24-hour high of $100, "
                        "so it bought BTC with 50% of the money")


def test_state_survives_json():
    closes = [100.0] * DAY + [96.0, 95.0, 93.0]
    expected, _ = walk(closes, {"stopLossPct": 3})
    state: dict = {}
    history = {"BTC": bars(closes)}
    got = {}
    for n in range(1, len(closes) + 1):
        h, now = upto(history, n)
        d = decide(h, {"stopLossPct": 3}, state, now)
        state = json.loads(json.dumps(state))
        if d is not None:
            got[n - 1] = d
    assert got == expected


def test_stop_loss_is_off_by_default_so_it_holds_through_the_fall_and_still_takes_profit():
    closes = [100.0] * DAY + [96.0] + ramp(96.0, (10, 80.0), (10, 99.0))
    out, state = walk(closes)
    sells = [(i, d) for i, d in out.items() if i > DAY and d.targets["BTC"] == 0]
    (i, d), = sells  # nothing sold on the way down to 80: the only sell is the profit
    assert "took the profit" in d.reason and closes[i] >= 96.0 * 1.03


def test_state_holding_keeps_a_position_bought_elsewhere():
    assert state_holding({}) == {"in_position": False, "entry_price": None, "exit_t": None}
    state = state_holding({"BTC": 100.0})
    h, now = upto({"BTC": bars([100.0] * DAY + [99.0])}, DAY + 1)
    assert decide(h, {"stopLossPct": 5}, state, now) is None  # no fresh start: it holds
    h, now = upto({"BTC": bars([100.0] * DAY + [99.0, 94.0])}, DAY + 2)
    d = decide(h, {"stopLossPct": 5}, state, now)
    assert d is not None and d.reason == "BTC fell 6.0% since the buy at $100, so the stop-loss sold it"
