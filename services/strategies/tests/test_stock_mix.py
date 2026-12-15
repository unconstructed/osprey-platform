import json
import random
from datetime import date, timedelta
from pathlib import Path

import pytest

from osprey_strategies import ALL, STOCK_MIXES, stock_mix_by_slug
from osprey_strategies.own_mix import COINS
from osprey_strategies.stock_mix import (
    decide,
    part_of,
    plan_legs,
    sma,
    targets_for,
    validate_loss_limit,
    validate_stock_settings,
)

RISK_LEVELS = Path(__file__).parents[3] / "packages/shared/risk-levels.json"
LEVEL_IDS = [lv["id"] for lv in json.loads(RISK_LEVELS.read_text())]
# stocks / bonds / T-bills: plan section 5, less the satellite
PARTS = {"stocks-cash-first": (30, 50, 20), "stocks-steady": (50, 40, 10), "stocks-balanced": (70, 25, 5),
         "stocks-bold": (85, 10, 5), "stocks-explorer": (95, 0, 5)}
UP = [100 + i * 0.1 for i in range(240)]  # SPY rising: every close of the last 40 is above its 200-day average
DOWN = [*UP, 100.0]  # the last close falls below it
STEADY = stock_mix_by_slug("stocks-steady").settings
STEADY_V1 = STEADY | {"protectPct": 75}  # version 1 had the trend switch on; running v1 mixes keep it
BASE = {"SPY": 0.35, "VXUS": 0.15, "BND": 0.4, "BIL": 0.1}
DEC = date(2026, 12, 1)
OWN = {"holdings": [{"symbol": "VOO", "pct": 60}, {"symbol": "BND", "pct": 40}], "protectPct": 50,
       "dropGuardPct": 15}


def test_five_osprey_mixes_one_per_level_in_plain_index_funds():
    assert [m.slug for m in STOCK_MIXES] == list(PARTS)
    assert [m.level for m in STOCK_MIXES] == LEVEL_IDS
    assert [m.protect_pct for m in STOCK_MIXES] == [0] * 5  # plain mixes: the lab's protection rules failed
    assert [m.loss_limit_pct for m in STOCK_MIXES] == [10, 20, 30, 40, 50]
    for m in STOCK_MIXES:
        assert stock_mix_by_slug(m.slug) is m and m.placeholder and m.version == 2 and m.benchmark == "SPY"
        assert m.drop_guard_pct == 0 and m.band_pct == 25
        assert sum(p for _, p in m.holdings) == 100
        parts = {"stocks": 0, "bonds": 0, "tbills": 0}
        for symbol, pct in m.holdings:
            parts[part_of(symbol)] += pct
        assert (parts["stocks"], parts["bonds"], parts["tbills"]) == PARTS[m.slug]
        symbols = {s for s, _ in m.holdings}
        assert symbols <= {"SPY", "VXUS", "BND", "BIL"} and not symbols & set(COINS)
        assert validate_stock_settings(m.settings) == m.settings
        text = " ".join((m.summary, *m.how_it_works, *m.risks)).lower()
        assert "the lab" not in text and "placeholder" not in text
    with pytest.raises(KeyError):
        stock_mix_by_slug("own-stocks")
    j = stock_mix_by_slug("stocks-steady").to_json()
    assert set(j) == {"slug", "name", "level", "version", "summary", "howItWorks", "risks", "benchmark", "holdings",
                      "settings", "lossLimitPct", "placeholder"}
    assert j["name"] == "Steady mix" and j["holdings"][2] == {"symbol": "BND", "pct": 40, "part": "bonds"}
    assert j["settings"] == {"holdings": [{"symbol": "SPY", "pct": 35}, {"symbol": "VXUS", "pct": 15},
                                          {"symbol": "BND", "pct": 40}, {"symbol": "BIL", "pct": 10}],
                             "protectPct": 0, "dropGuardPct": 0, "bandPct": 25}
    assert j["howItWorks"][1].startswith("Once a month, or when a fund drifts more than 25% from its share")
    assert not {e.spec.slug for e in ALL} & {m.slug for m in STOCK_MIXES}


GOOD = {"holdings": [{"symbol": "SPY", "pct": 60}, {"symbol": "BND", "pct": 40}]}
WHOLE = "Each holding is a whole percent from 1 to 100."
GUARD = "The drop guard is off or a whole percent from 5 to 50."
BAND = "The drift band is a whole percent from 5 to 50."


@pytest.mark.parametrize("settings, text", [
    ({}, "Pick at least one holding."),
    ({"holdings": []}, "Pick at least one holding."),
    ({"holdings": [{"symbol": "SPY", "pct": 60}, {"symbol": "BND", "pct": 44}]},
     "Your holdings add up to 104%. Make them 100% or less; the rest stays in cash."),
    ({"holdings": [{"symbol": f"S{i}", "pct": 1} for i in range(31)]}, "A mix can hold at most 30 holdings."),
    ({"holdings": [{"symbol": "SPY", "pct": 2.5}]}, WHOLE),
    ({"holdings": [{"symbol": "SPY", "pct": 0}]}, WHOLE),
    ({"holdings": [{"symbol": "SPY", "pct": True}]}, WHOLE),
    ({"holdings": ["SPY"]}, WHOLE),
    ({"holdings": [{"symbol": "", "pct": 10}]}, "Pick a fund or stock for each holding."),
    ({"holdings": [{"symbol": "$$$", "pct": 10}]}, "$$$ can't be traded here."),
    ({"holdings": [{"symbol": "spy", "pct": 10}, {"symbol": "SPY", "pct": 10}]}, "SPY is in the mix twice."),
    (GOOD | {"protectPct": 30}, "Gain protection moves none, a quarter, half, most or all of the stocks part."),
    (GOOD | {"protectPct": 50, "dropGuardPct": 4}, GUARD),
    (GOOD | {"protectPct": 50, "dropGuardPct": 51}, GUARD),
    (GOOD | {"bandPct": 4}, BAND),
    (GOOD | {"bandPct": 51}, BAND),
    (GOOD | {"dropGuardPct": 15}, "Pick how much gain protection moves first."),
    (GOOD | {"satellitePct": 10}, 'A stock mix has no setting called "satellitePct".'),
])
def test_bad_settings_get_the_customers_text(settings, text):
    with pytest.raises(ValueError) as e:
        validate_stock_settings(settings)
    assert str(e.value) == text


def test_good_settings_are_filled_in_and_the_broker_is_asked():
    assert validate_stock_settings({"holdings": [{"symbol": " brk.b ", "pct": 95.0}]}) == {
        "holdings": [{"symbol": "BRK.B", "pct": 95}], "protectPct": 0, "dropGuardPct": 0, "bandPct": 25}
    assert validate_stock_settings(OWN)["dropGuardPct"] == 15
    with pytest.raises(ValueError, match="XYZ can't be traded here."):
        validate_stock_settings({"holdings": [{"symbol": "XYZ", "pct": 10}]}, can_trade=lambda s: s != "XYZ")
    assert validate_loss_limit(20) == validate_loss_limit(20.0) == 20
    for bad in (4, 96, 2.5, "20", None):
        with pytest.raises(ValueError, match="The loss limit is a whole percent from 5 to 95."):
            validate_loss_limit(bad)


def test_gain_protection_moves_part_of_the_stocks_to_t_bills():
    assert targets_for(STEADY) == BASE
    assert targets_for(STEADY, protect=True) == BASE  # protection off
    assert targets_for(STEADY_V1, protect=True) == {"SPY": 0.0875, "VXUS": 0.0375, "BND": 0.4, "BIL": 0.475}
    # a mix without BIL lists it at 0, so the protected part is sold when protection ends
    assert targets_for(OWN) == {"VOO": 0.6, "BND": 0.4, "BIL": 0.0}
    assert targets_for(OWN, protect=True) == {"VOO": 0.3, "BND": 0.4, "BIL": 0.3}
    assert targets_for({"holdings": [{"symbol": "VOO", "pct": 90}]}, protect=True) == {"VOO": 0.9}  # none chosen
    assert sma([1.0, 2.0, 3.0], 2) == 2.5 and sma([1.0], 2) is None


def again(d, closes, settings, held, value, on):
    """The next session, with the state through JSON as the API keeps it."""
    state = json.loads(json.dumps(d.state))
    assert state == d.state
    return decide(closes, settings, state, held, value, on)


def test_it_starts_then_waits_then_rebalances_each_month_and_on_drift():
    d = decide(UP, STEADY, {}, {}, 1000.0, DEC)
    assert d.targets == BASE and d.reason == "Starting position: 35% SPY, 15% VXUS, 40% BND, 10% BIL."
    assert d.state["month"] == "2026-12" and d.state["protect"] is False and "peak" not in d.state
    d = again(d, UP, STEADY, {"SPY": 0.33, "VXUS": 0.14, "BND": 0.43, "BIL": 0.1}, 1003.0, DEC + timedelta(1))
    assert d.targets is None and d.reason is None and d.state["month"] == "2026-12"
    drifted = {"SPY": 0.28, "VXUS": 0.12, "BND": 0.52, "BIL": 0.08, "cash": 0.0}
    d = again(d, UP, STEADY, drifted, 990.0, DEC + timedelta(2))
    assert d.targets == BASE and d.reason == "BND drifted to 52% against its 40%, so the mix rebalances."
    # the customer skipped it: the book is the same next session, so it asks again
    d = again(d, UP, STEADY, drifted, 990.0, DEC + timedelta(3))
    assert d.targets == BASE and d.reason == "BND drifted to 52% against its 40%, so the mix rebalances."
    d = again(d, UP, STEADY, BASE, 1000.0, date(2027, 1, 4))
    assert d.targets == BASE and d.reason == "Monthly rebalance: back to 35% SPY, 15% VXUS, 40% BND, 10% BIL."
    # a skipped monthly rebalance is not asked again in the same month while the mix is inside its band
    assert again(d, UP, STEADY, BASE, 1000.0, date(2027, 1, 5)).targets is None


def test_a_book_that_holds_nothing_yet_starts_rather_than_drifts():
    d = decide(UP, STEADY, {}, {}, 1000.0, DEC)
    # its starting rebalance expired: the next session the book is still all cash
    d = again(d, UP, STEADY, {"cash": 1.0}, 1000.0, DEC + timedelta(1))
    assert d.targets == BASE and d.reason == "Starting position: 35% SPY, 15% VXUS, 40% BND, 10% BIL."


def test_a_reason_names_at_most_ten_parts_of_the_mix_so_it_stays_short():
    many = {"holdings": [{"symbol": f"Z{i:02d}ABCD.B", "pct": 3} for i in range(30)], "protectPct": 50,
            "dropGuardPct": 50, "bandPct": 5}  # 30 ten-letter symbols: all of them would make a reason of 500+
    d = decide(UP, many, {}, {}, 1000.0, DEC)
    assert d.reason is not None and d.reason.endswith(", 3% Z07ABCD.B and 23 more.") and len(d.reason) < 200
    held = {"Z00ABCD.B": 1.0}
    reasons = [again(d, DOWN, many, held, 1000.0, DEC + timedelta(1)).reason,  # below the average
               again(d, UP, many, held, 400.0, DEC + timedelta(1)).reason]  # the drop guard
    assert all(r is not None and r.endswith(" and 24 more.") and len(r) < 300 for r in reasons)


def test_a_holding_with_a_target_of_zero_counts_as_drift_from_a_dollar():
    d = decide(UP, OWN, {}, {}, 1000.0, DEC)
    assert d.reason == "Starting position: 60% VOO, 40% BND."
    small = {"VOO": 0.6, "BND": 0.3995, "BIL": 0.0005}
    assert again(d, UP, OWN, small, 1000.0, DEC + timedelta(1)).targets is None  # $0.50 of BIL
    d = again(d, UP, OWN, {"VOO": 0.6, "BND": 0.39, "BIL": 0.01}, 1000.0, DEC + timedelta(1))
    assert d.reason == "BIL drifted to 1% against its 0%, so the mix rebalances."


def test_the_trend_switch_follows_the_200_day_average_without_waiting():
    d = decide(UP, STEADY_V1, {}, {}, 1000.0, DEC)
    d = again(d, DOWN, STEADY_V1, BASE, 1000.0, DEC + timedelta(1))
    assert d.targets == {"SPY": 0.0875, "VXUS": 0.0375, "BND": 0.4, "BIL": 0.475} and d.state["protect"] is True
    assert d.reason == ("The S&P 500 closed below its 200-day average, so 75% of the stocks part moves to T-bills: "
                        "8.8% SPY, 3.8% VXUS, 40% BND, 47.5% BIL.")
    held = dict(d.targets)
    assert again(d, DOWN, STEADY_V1, held, 1000.0, DEC + timedelta(2)).targets is None
    d = again(d, UP, STEADY_V1, held, 1000.0, DEC + timedelta(2))
    assert d.targets == BASE and d.reason == ("The S&P 500 closed above its 200-day average, so the stocks part "
                                              "moves back: 35% SPY, 15% VXUS, 40% BND, 10% BIL.")
    # under 200 closes there is no average, so no protection
    assert decide([100.0] * 150 + [50.0], STEADY_V1, {}, {}, 1000.0, DEC).targets == BASE


def test_osprey_mixes_never_protect():
    for m in STOCK_MIXES:
        base = targets_for(m.settings)
        d = decide(UP, m.settings, {}, {}, 1000.0, DEC)
        assert d.targets == base
        d = again(d, DOWN, m.settings, dict(base), 1000.0, DEC + timedelta(1))
        assert d.targets is None and d.state["protect"] is False
        assert again(d, DOWN, m.settings, dict(base), 600.0, DEC + timedelta(2)).targets is None


def test_the_drop_guard_holds_for_20_sessions_of_closes_above_the_average_then_lets_go():
    d = decide(UP, OWN, {}, {}, 1000.0, DEC)
    d = again(d, UP, OWN, {"VOO": 0.6, "BND": 0.4}, 1100.0, DEC + timedelta(1))
    assert d.targets is None and d.state["peak"] == 1100.0
    d = again(d, UP, OWN, {"VOO": 0.6, "BND": 0.4}, 930.0, DEC + timedelta(2))  # 15.5% under the high
    assert d.targets == {"VOO": 0.3, "BND": 0.4, "BIL": 0.3} and d.state["guard"] is True
    assert d.reason == ("Your mix fell 15.5% from its high, so 50% of its stocks part moves to T-bills: "
                        "30% VOO, 40% BND, 30% BIL.")
    held = dict(d.targets)
    # the S&P 500 is already above its average: the guard still holds (the D2/D3 bug)
    for n in range(1, 20):
        d = again(d, UP, OWN, held, 950.0, DEC + timedelta(2 + n))
        assert d.targets is None and d.state["guard"] is True and d.state["guardDays"] == n
    # one close under the average in the last 20 keeps it on
    dip = [*UP[:230], 50.0, *UP[231:]]
    held_on = again(d, dip, OWN, held, 950.0, DEC + timedelta(22))
    assert held_on.targets is None and held_on.state["guard"] is True
    d = again(d, UP, OWN, held, 960.0, DEC + timedelta(22))
    assert d.targets == {"VOO": 0.6, "BND": 0.4, "BIL": 0.0}
    assert d.reason == ("The S&P 500 closed above its 200-day average for 20 sessions, so the drop guard lets go: "
                        "back to 60% VOO, 40% BND.")
    assert d.state["guard"] is False and d.state["peak"] == 960.0  # the high starts again from here


def test_decide_leaves_the_state_it_is_given_alone():
    state = {"month": "2026-11", "targets": BASE, "protect": False}
    before = json.dumps(state)
    decide(UP, STEADY, state, BASE, 1000.0, DEC)
    assert json.dumps(state) == before


def test_plan_legs_sells_first_then_buys_with_the_cash_there_will_be():
    shares = {"SPY": 1.0, "BND": 10.0, "OLD": 2.0}
    prices = {"SPY": 400.0, "BND": 70.0, "OLD": 50.0, "BIL": 100.0}
    legs = plan_legs({"SPY": 0.5, "BND": 0.3, "BIL": 0.2}, shares, prices, 100.0)  # worth 1,300
    assert [(leg.side, leg.symbol) for leg in legs] == [("sell", "BND"), ("sell", "OLD"), ("buy", "SPY"),
                                                        ("buy", "BIL")]
    assert legs[0].qty == 4.428571428 and legs[0].usd == 310.0
    assert legs[1].qty == 2.0 and legs[1].usd == 100.0  # not in the targets: every share
    # the BND sale brings in a hair under $310 (whole billionths of a share), so the buys fit it, cents rounded down
    assert (legs[2].usd, legs[2].qty, legs[3].usd) == (249.99, None, 259.99)
    # a target of 0 sells every share; no price is needed for a symbol neither held nor wanted
    legs = plan_legs({"SPY": 0.0, "BND": 0.0}, {"SPY": 3.3}, {"SPY": 100.0}, 0.0)
    assert [(leg.side, leg.symbol, leg.qty) for leg in legs] == [("sell", "SPY", 3.3)]
    # buys are scaled down to the cash there is
    legs = plan_legs({"SPY": 0.5, "BND": 0.5}, {}, prices, 100.0, 1000.0)
    assert [(leg.symbol, leg.usd) for leg in legs] == [("SPY", 50.0), ("BND", 50.0)]
    # legs under $1 are skipped, sells of a target of 0 too
    assert plan_legs({"SPY": 0.999}, {"SPY": 1.0, "BIL": 0.005}, prices | {"SPY": 100.0}, 0.5) == []


def sessions(start: date, n: int) -> list[date]:
    out: list[date] = []
    day = start
    while len(out) < n:
        if day.weekday() < 5:
            out.append(day)
        day += timedelta(1)
    return out


@pytest.mark.parametrize("settings", [*(m.settings for m in STOCK_MIXES), OWN], ids=[*PARTS, "own"])
def test_a_book_follows_its_decisions_on_random_markets(settings):
    rng = random.Random(7)
    symbols = sorted({h["symbol"] for h in settings["holdings"]} | {"BIL"})
    prices = dict.fromkeys(symbols, 100.0)
    spy = [100 * (1 + i / 1000) for i in range(200)]
    shares: dict[str, float] = {}
    state: dict = {}
    reasons: list[str] = []
    cash = 10_000.0
    for day in sessions(date(2024, 1, 2), 500):
        spy.append(spy[-1] * (1 + rng.gauss(0.0003, 0.012)))
        for s in symbols:
            prices[s] *= 1 + (rng.gauss(0.0001, 0.0001) if s == "BIL" else rng.gauss(0.0003, 0.01))
        value = cash + sum(q * prices[s] for s, q in shares.items())
        held = {s: q * prices[s] / value for s, q in shares.items()}
        d = decide(spy, settings, state, held, value, day)
        state = json.loads(json.dumps(d.state))
        if d.targets is None:
            continue
        assert d.reason and "\n" not in d.reason and all(t >= 0 for t in d.targets.values())
        assert sum(d.targets.values()) <= 1 + 1e-9
        reasons.append(d.reason)
        for leg in plan_legs(d.targets, shares, prices, cash):
            if leg.side == "sell":
                assert leg.qty is not None and leg.qty <= shares[leg.symbol]
                shares[leg.symbol] -= leg.qty
                cash += leg.qty * prices[leg.symbol]
            else:
                shares[leg.symbol] = shares.get(leg.symbol, 0.0) + leg.usd / prices[leg.symbol]
                cash -= leg.usd
            assert cash >= -1e-6
    assert reasons[0].startswith("Starting position: ")
    assert sum(r.startswith("Monthly rebalance") for r in reasons) >= 10
