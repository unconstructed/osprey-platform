import json

import pytest

from osprey_strategies.steady_mix import decide

from .series import bars, upto

FLAT = 12


def run(btc: list[float], eth: list[float], state: dict, settings: dict | None = None):
    history, now = upto({"BTC": bars(btc), "ETH": bars(eth)}, len(btc))
    return decide(history, settings or {}, state, now)


def test_first_call_is_the_starting_position():
    state: dict = {}
    d = run([60_000.0] * FLAT, [3_000.0] * FLAT, state)
    assert d is not None
    assert d.targets == {"BTC": 0.24, "ETH": 0.16}
    assert d.reason == "Starting position: 24% BTC, 16% ETH, 60% cash"
    assert state["prices"] == {"BTC": 60_000.0, "ETH": 3_000.0}


def test_small_drift_does_nothing_then_big_drift_rebalances():
    state: dict = {}
    run([100.0] * FLAT, [100.0] * FLAT, state)
    assert run([100.0] * FLAT + [110.0], [100.0] * (FLAT + 1), state) is None  # BTC share 25.8%, inside the band
    d = run([100.0] * FLAT + [200.0], [100.0] * (FLAT + 1), state)  # BTC share 38.7%, out of 24% +- 30%
    assert d is not None
    assert d.targets == {"BTC": 0.24, "ETH": 0.16}
    assert d.reason == "BTC drifted to 38.7% of the mix (target 24%), so it rebalanced to 24% BTC, 16% ETH, 60% cash"
    assert state["prices"]["BTC"] == 200.0
    assert run([100.0] * FLAT + [200.0, 200.0], [100.0] * (FLAT + 2), state) is None  # back on target


def test_falling_coin_triggers_rebalance_and_wider_band_waits():
    state: dict = {}
    run([100.0] * FLAT, [100.0] * FLAT, state)
    d = run([100.0] * (FLAT + 1), [100.0] * FLAT + [50.0], state)
    assert d is not None and d.reason.startswith("ETH drifted to 8.7% of the mix (target 16%)")
    state = {}
    run([100.0] * FLAT, [100.0] * FLAT, state, {"bandPct": 50})
    assert run([100.0] * (FLAT + 1), [100.0] * FLAT + [50.0], state, {"bandPct": 50}) is None


def test_tight_band_rebalances_on_a_move_the_default_band_ignores():
    up = [100.0] * FLAT + [115.0]  # BTC share 26.6%: outside 24% +- 10%, inside +- 30%
    for band, rebalances in ((10, True), (20, False), (30, False)):
        state: dict = {}
        run([100.0] * FLAT, [100.0] * FLAT, state, {"bandPct": band})
        d = run(up, [100.0] * (FLAT + 1), state, {"bandPct": band})
        assert (d is not None) == rebalances, band
        if d is not None:
            assert d.reason.startswith("BTC drifted to 26.6% of the mix (target 24%)")


def test_settings_change_moves_to_the_new_mix():
    state: dict = {}
    run([100.0] * FLAT, [100.0] * FLAT, state)
    d = run([100.0] * FLAT, [100.0] * FLAT, state, {"cryptoSharePct": 60, "btcSplitPct": 80})
    assert d is not None
    assert d.targets == {"BTC": 0.48, "ETH": 0.12}
    assert d.reason == "Your settings changed, so it moved to 48% BTC, 12% ETH, 40% cash"


def test_missing_history_returns_none_and_keeps_state():
    state: dict = {}
    assert run([], [], state) is None
    assert state == {}


def test_state_survives_json():
    state: dict = {}
    run([100.0] * FLAT, [100.0] * FLAT, state)
    state = json.loads(json.dumps(state))
    d = run([100.0] * FLAT + [200.0], [100.0] * (FLAT + 1), state)
    assert d is not None and d.reason.startswith("BTC drifted")


def test_cash_first_mix_keeps_most_of_it_in_cash():
    from osprey_strategies.steady_mix import CASH_FIRST, decide_cash_first

    history = {"BTC": bars([100.0]), "ETH": bars([10.0])}
    h, now = upto(history, 1)
    d = decide_cash_first(h, {}, {}, now)
    assert d is not None
    assert d.targets == {"BTC": 0.1, "ETH": 0.1} and d.reason == "Starting position: 10% BTC, 10% ETH, 80% cash"
    # the most crypto it takes is 30%, and no coin goes over Cash-first's 20%
    d = decide_cash_first(h, {"cryptoSharePct": 30, "btcSplitPct": 100}, {}, now)
    assert d is not None
    assert d.targets == {"BTC": 0.2, "ETH": 0.0}
    with pytest.raises(ValueError, match="from 5% to 30%"):
        decide_cash_first(h, {"cryptoSharePct": 40}, {}, now)
    assert CASH_FIRST.level == "cash-first"
