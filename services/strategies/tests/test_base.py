import json

import pytest

from osprey_strategies import LEVELS, apply_guardrails, by_slug, validate_settings
from osprey_strategies.base import mix_text, pct_text


def test_validate_fills_defaults():
    spec = by_slug("dip-buy-btc").spec
    assert validate_settings(spec, None) == {
        "dropPct": 3, "buySharePct": 50, "buyCount": 1, "nextDropPct": 3, "takeProfitPct": 3, "stopLossPct": 0,
        "lookbackHours": 24,
    }
    assert validate_settings(spec, {"dropPct": 5.0})["dropPct"] == 5


def test_exits_closer_than_2_percent_are_refused_and_0_turns_the_stop_loss_off():
    spec = by_slug("dip-buy-btc").spec
    assert validate_settings(spec, {"stopLossPct": 0, "takeProfitPct": 2})["stopLossPct"] == 0
    assert validate_settings(spec, {"stopLossPct": 2})["stopLossPct"] == 2
    with pytest.raises(ValueError, match="Stop-loss at must be a whole number from 2% to 50%, or 0 for off."):
        validate_settings(spec, {"stopLossPct": 1})
    with pytest.raises(ValueError, match="Take profit at must be a whole number from 2% to 100%."):
        validate_settings(spec, {"takeProfitPct": 1})
    stop = next(s for s in spec.to_json()["settings"] if s["key"] == "stopLossPct")
    assert (stop["min"], stop["off"]) == (2, True)


def test_validate_rejects_unknown_key():
    with pytest.raises(ValueError, match='BTC dip buyer has no setting called "foo".'):
        validate_settings(by_slug("dip-buy-btc").spec, {"foo": 1})


@pytest.mark.parametrize("value", [0, 51, 2.5, "3", True, None, float("nan"), float("inf")])
def test_validate_rejects_values_outside_the_range(value):
    with pytest.raises(ValueError, match=r"^Fall to buy must be a whole number from 1% to 50%\.$"):
        validate_settings(by_slug("dip-buy-btc").spec, {"dropPct": value})


def test_validate_message_units():
    with pytest.raises(ValueError, match=r"^Measure over must be a whole number from 1 hours to 168 hours\.$"):
        validate_settings(by_slug("momentum-bold").spec, {"lookbackHours": 200})
    with pytest.raises(ValueError, match=r"^Coins to hold must be a whole number from 1 coins to 8 coins\.$"):
        validate_settings(by_slug("momentum-bold").spec, {"topK": 9})


def test_validate_takes_any_typed_whole_number_in_the_range():
    spec = by_slug("dip-buy-btc").spec
    assert validate_settings(spec, {"dropPct": 4, "stopLossPct": 5, "lookbackHours": 12.0}) == {
        "dropPct": 4, "buySharePct": 50, "buyCount": 1, "nextDropPct": 3, "takeProfitPct": 3, "stopLossPct": 5,
        "lookbackHours": 12}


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


def test_a_huge_whole_number_is_refused_like_any_other():
    spec = by_slug("dip-buy-btc").spec
    for value in (10**400, -(10**400), float("inf"), float("nan"), 2.5, True, "3"):
        try:
            validate_settings(spec, {"stopLossPct": value})
        except ValueError as e:
            assert str(e) == "Stop-loss at must be a whole number from 2% to 50%, or 0 for off."
        else:
            raise AssertionError(value)
