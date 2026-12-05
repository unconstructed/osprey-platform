import json

import pytest

from osprey_strategies import LEVELS, apply_guardrails, by_slug, validate_settings
from osprey_strategies.base import mix_text, pct_text


def test_validate_fills_defaults():
    spec = by_slug("dip-buy-btc").spec
    assert validate_settings(spec, None) == {
        "dropPct": 3, "buySharePct": 50, "takeProfitPct": 3, "stopLossPct": 3, "lookbackHours": 24,
    }
    assert validate_settings(spec, {"dropPct": 5.0})["dropPct"] == 5


def test_validate_rejects_unknown_key():
    with pytest.raises(ValueError, match='BTC dip buyer has no setting called "foo".'):
        validate_settings(by_slug("dip-buy-btc").spec, {"foo": 1})


@pytest.mark.parametrize("value", [4, "3", True, None, float("nan")])
def test_validate_rejects_values_not_in_options(value):
    with pytest.raises(ValueError, match=r"^Fall to buy must be 2%, 3%, 5% or 8%\.$"):
        validate_settings(by_slug("dip-buy-btc").spec, {"dropPct": value})


def test_validate_message_units():
    with pytest.raises(ValueError, match=r"^Measure over must be 24 hours, 72 hours or 168 hours\.$"):
        validate_settings(by_slug("momentum-bold").spec, {"lookbackHours": 12})
    with pytest.raises(ValueError, match=r"^Coins to hold must be 2 coins, 3 coins or 4 coins\.$"):
        validate_settings(by_slug("momentum-bold").spec, {"topK": 1})


def test_guardrails_cap_coins_and_keep_cash():
    assert apply_guardrails({"BTC": 0.75}, "balanced") == {"BTC": 0.7}
    out = apply_guardrails({"BTC": 0.6, "ETH": 0.6}, "steady")
    assert out == {"BTC": 0.4, "ETH": 0.4}  # capped at 60% each, then scaled to leave 20% cash
    out = apply_guardrails({c: 1 / 3 for c in ("A", "B", "C")}, "bold")
    assert out == {"A": 0.3333, "B": 0.3333, "C": 0.3333}
    assert LEVELS["steady"].min_cash_pct == 20 and LEVELS["steady"].max_coin_pct == 60


def test_text_helpers():
    assert pct_text(0.24) == "24%" and pct_text(0.0333) == "3.3%"
    assert mix_text({"BTC": 0.24, "ETH": 0.16}) == "24% BTC, 16% ETH, 60% cash"


def test_spec_json_is_camel_case_and_json_able():
    data = by_slug("steady-mix").spec.to_json()
    assert data["placeholder"] is True and data["howItWorks"] and data["settings"][0]["options"] == [20, 30, 40, 50, 60]
    assert json.loads(json.dumps(data)) == data
