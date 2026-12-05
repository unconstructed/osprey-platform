import pytest

from osprey_strategies import by_slug, validate_settings
from osprey_strategies.own_mix import SPEC, decide, targets_for

from .series import bars, upto

FLAT = 12


def run(btc: list[float], eth: list[float], state: dict, settings: dict):
    history, now = upto({"BTC": bars(btc), "ETH": bars(eth)}, len(btc))
    return decide(history, settings, state, now)


def test_it_is_the_customers_own_and_takes_any_split():
    assert by_slug("own-mix").spec is SPEC and SPEC.own and not SPEC.placeholder
    assert SPEC.to_json()["own"] is True
    assert targets_for({}) == {"BTC": 0.24, "ETH": 0.16}
    assert targets_for({"cryptoSharePct": 100, "btcSplitPct": 100}) == {"BTC": 1.0, "ETH": 0.0}
    assert targets_for({"cryptoSharePct": 70, "btcSplitPct": 30}) == {"BTC": 0.21, "ETH": 0.49}
    assert targets_for({"cryptoSharePct": 15, "btcSplitPct": 33}) == {"BTC": 0.0495, "ETH": 0.1005}
    with pytest.raises(ValueError, match="Crypto share must be a whole number from 1% to 100%"):
        validate_settings(SPEC, {"cryptoSharePct": 0})


def test_all_btc_starts_then_rebalances_only_btc():
    settings = {"cryptoSharePct": 50, "btcSplitPct": 100, "bandPct": 10}
    state: dict = {}
    d = run([100.0] * FLAT, [100.0] * FLAT, state, settings)
    assert d is not None and d.targets == {"BTC": 0.5, "ETH": 0.0}
    assert d.reason == "Starting position: 50% BTC, 50% cash"
    assert run([100.0] * FLAT + [100.0], [100.0] * FLAT + [10.0], state, settings) is None  # holds no ETH
    d = run([100.0] * FLAT + [130.0], [100.0] * (FLAT + 1), state, settings)  # BTC 56.5%, out of 50% +- 10%
    assert d is not None and d.reason.startswith("BTC drifted to 56.5% of the mix (target 50%)")


def test_changed_settings_move_to_the_new_mix():
    state: dict = {}
    run([100.0] * FLAT, [100.0] * FLAT, state, {})
    d = run([100.0] * FLAT, [100.0] * FLAT, state, {"cryptoSharePct": 20})
    assert d is not None and d.reason == "Your settings changed, so it moved to 12% BTC, 8% ETH, 80% cash"
