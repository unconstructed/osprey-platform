import pytest

from osprey_strategies import by_slug, validate_settings
from osprey_strategies.own_mix import COINS, SPEC, decide, targets_for, upgrade

from .series import bars, upto

FLAT = 12
ZERO = {c: 0.0 for c in COINS}


def run(prices: dict[str, list[float]], state: dict, settings: dict):
    history, now = upto({c: bars(p) for c, p in prices.items()}, len(next(iter(prices.values()))))
    return decide(history, settings, state, now)


def test_it_is_the_customers_own_and_takes_any_coins():
    assert by_slug("own-mix").spec is SPEC and SPEC.own and not SPEC.placeholder
    assert SPEC.to_json()["own"] is True and len(SPEC.coins) == 12
    assert targets_for({}) == {"BTC": 0.25, "ETH": 0.15}  # the builder starts on 40% crypto
    assert targets_for({"btcPct": 0, "ethPct": 0, "solPct": 30, "aeroPct": 5}) == {"SOL": 0.3, "AERO": 0.05}
    assert targets_for({"btcPct": 100, "ethPct": 0}) == {"BTC": 1.0}  # the API refuses it: no level allows it
    with pytest.raises(ValueError, match="Pick at least one coin for your mix."):
        targets_for({"btcPct": 0, "ethPct": 0})
    with pytest.raises(ValueError, match="Your coins add up to 110%. Keep them at 100% or less: the rest is cash."):
        targets_for({"btcPct": 60, "ethPct": 50})
    with pytest.raises(ValueError, match="SOL share must be a whole number from 0% to 100%"):
        validate_settings(SPEC, {"solPct": 2.5})


def test_a_mix_from_before_any_coins_keeps_its_crypto_share():
    assert upgrade({"cryptoSharePct": 40, "btcSplitPct": 60, "bandPct": 20}) == {"btcPct": 24, "ethPct": 16,
                                                                                 "bandPct": 20}
    assert upgrade({"cryptoSharePct": 15, "btcSplitPct": 33, "bandPct": 30})["ethPct"] == 10  # BTC 4.95 -> 5
    assert upgrade({"btcPct": 10}) == {"btcPct": 10}


def test_it_starts_then_rebalances_only_its_own_coins():
    settings = {"btcPct": 30, "ethPct": 0, "solPct": 20, "bandPct": 10}
    state: dict = {}
    d = run({"BTC": [100.0] * FLAT, "SOL": [100.0] * FLAT}, state, settings)  # no bars needed for other coins
    assert d is not None and d.targets == ZERO | {"BTC": 0.3, "SOL": 0.2}
    assert d.reason == "Starting position: 30% BTC, 20% SOL, 50% cash"
    assert run({"BTC": [100.0] * (FLAT + 1), "SOL": [100.0] * (FLAT + 1), "ETH": [100.0] * FLAT + [10.0]}, state,
               settings) is None  # holds no ETH
    d = run({"BTC": [100.0] * FLAT + [130.0], "SOL": [100.0] * (FLAT + 1)}, state, settings)
    assert d is not None and d.reason.startswith("BTC drifted to 35.8% of the mix (target 30%)")


def test_a_coin_taken_out_goes_to_zero_and_an_old_all_btc_mix_does_not_trade():
    state: dict = {}
    flat = {"BTC": [100.0] * FLAT, "ETH": [100.0] * FLAT, "SOL": [100.0] * FLAT}
    run(flat, state, {"btcPct": 20, "ethPct": 10, "solPct": 10})
    d = run(flat, state, {"btcPct": 20, "ethPct": 20})
    assert d is not None and d.targets["SOL"] == 0.0 and d.targets["ETH"] == 0.2
    assert d.reason == "Your settings changed, so it moved to 20% BTC, 20% ETH, 60% cash"
    # an all-BTC mix saved before any coins kept ETH at 0 in its state: still the same mix
    state = {"targets": {"BTC": 0.5, "ETH": 0.0}, "prices": {"BTC": 100.0, "ETH": 100.0}}
    assert run(flat, state, {"btcPct": 50, "ethPct": 0}) is None
