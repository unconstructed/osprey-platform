"""Test it first's power-user extras (testextras.py and stocktest.add_extras): the outcome range on hand-built
paths, the fees-double run, and the nearby settings."""

from __future__ import annotations

import math
import random
from datetime import date
from typing import Any

import pytest
from test_stock_test import END, RISING, rule, series, weekdays

from osprey_engine import stocktest, testextras
from osprey_engine.testextras import Knob, nearby, neighbours, nudged, outcome_range, sharpe, verdict

# ---------------------------------------------------------------------------------------------- outcome range


def test_a_steady_path_has_one_outcome_its_own() -> None:
    """Every day returns the same, so every resampled path is the test itself: no spread and no fall."""
    values = [10_000 * 1.0004**i for i in range(2521)]
    r = outcome_range(values, values, years=10.0)
    own = ((1.0004**2520) ** (1 / 10) - 1) * 100
    assert r["typicalYearlyPct"] == r["badYearlyPct"] == r["worst20YearlyPct"] == pytest.approx(round(own, 2))
    assert r["worstDropPct"] == 0
    assert r["paths"] == testextras.PATHS and r["blockSessions"] == testextras.BLOCK


def test_a_flat_line_gives_a_flat_range_at_zero() -> None:
    r = outcome_range([5_000.0] * 300, [5_000.0] * 300, years=1.2)
    assert r == {"typicalYearlyPct": 0.0, "badYearlyPct": 0.0, "worst20YearlyPct": 0.0, "worstDropPct": 0.0,
                 "sharpe": 0.0, "sp500Sharpe": 0.0, "paths": testextras.PATHS, "blockSessions": testextras.BLOCK}


def test_the_same_seed_gives_the_same_range_and_the_order_is_typical_bad_worst() -> None:
    rng = random.Random(3)
    values = [10_000.0]
    for _ in range(1500):
        values.append(values[-1] * (1 + rng.gauss(0.0003, 0.012)))
    a = outcome_range(values, values, years=6.0)
    assert a == outcome_range(values, values, years=6.0)
    assert a != outcome_range(values, values, years=6.0, seed=1)
    assert a["typicalYearlyPct"] > a["badYearlyPct"] > a["worst20YearlyPct"]
    assert 0 < a["worstDropPct"] < 100


def test_a_path_that_halves_once_by_hand() -> None:
    """Two returns, +100% then -50%, resampled in blocks of one: each path of two draws is up-up (x4), up-down or
    down-up (x1), or down-down (x0.25), a quarter of the time each. Over one year: the 50th percentile is 0%, the
    10th and 5th -75%; the worst fall of a 1-in-20 bad path is 75%."""
    r = outcome_range([1.0, 2.0, 1.0], [1.0, 1.0, 1.0], years=1.0, paths=4000, block=1)
    assert r["typicalYearlyPct"] == 0.0
    assert r["badYearlyPct"] == r["worst20YearlyPct"] == -75.0
    assert r["worstDropPct"] == 75.0


def test_sharpe_by_hand() -> None:
    values = [100.0, 101.0, 100.0, 101.0]
    r = [0.01, 100 / 101 - 1, 0.01]
    mean = sum(r) / 3
    sd = math.sqrt(sum((x - mean) ** 2 for x in r) / 2)
    assert sharpe(values) == pytest.approx(mean / sd * math.sqrt(252))
    assert sharpe([1.0, 1.0, 1.0]) == 0.0 and sharpe([1.0]) == 0.0


# ---------------------------------------------------------------------------------------------- nearby settings

BAND = Knob("bandPct", "Drift band", 25, 5, 50, True)
GUARD = Knob("dropGuardPct", "Drop guard", 10, 5, 50, True)


def test_nudges_are_20_percent_rounded_as_the_setting_is() -> None:
    assert nudged(BAND, 0.8) == 20 and nudged(BAND, 1.2) == 30
    small = Knob("n", "n", 2, 1, 20, True)
    assert nudged(small, 0.8) == 1 and nudged(small, 1.2) == 3  # 1.6 and 2.4 round back to 2: a step of one
    pct = Knob("dropPct", "Fall", 7.5, 1, 50, False)
    assert nudged(pct, 0.8) == 6.0 and nudged(pct, 1.2) == 9.0


def test_two_settings_make_a_grid_and_three_each_alone() -> None:
    mode, cells = neighbours([BAND, GUARD])
    assert mode == "grid" and len(cells) == 8 and {"bandPct": 25, "dropGuardPct": 10} not in cells
    assert {"bandPct": 20, "dropGuardPct": 12} in cells and {"bandPct": 30, "dropGuardPct": 8} in cells
    mode, cells = neighbours([BAND])
    assert mode == "grid" and cells == [{"bandPct": 20}, {"bandPct": 30}]
    third = Knob("bandPoints", "Points", 10, 1, 50, True)
    mode, cells = neighbours([BAND, GUARD, third])
    assert mode == "each" and len(cells) == 6
    assert cells[0] == {"bandPct": 20, "dropGuardPct": 10, "bandPoints": 10}


def test_the_verdict_keeps_70_percent() -> None:
    assert verdict(10.0, [{"yearlyPct": 7.0}, {"yearlyPct": 12.0}]) == "solid"
    assert verdict(10.0, [{"yearlyPct": 6.99}, {"yearlyPct": 12.0}]) == "fragile"
    assert verdict(10.0, [{"yearlyPct": None}, {"yearlyPct": 9.0}]) == "solid"  # a skipped cell doesn't count
    assert verdict(-1.0, [{"yearlyPct": 3.0}]) == "no_gain"
    assert verdict(10.0, [{"yearlyPct": None}]) == "none"


def test_cells_outside_the_range_refused_or_out_of_time_are_skipped_not_run() -> None:
    top = Knob("bandPct", "Drift band", 45, 5, 50, True)  # 54 is outside the range
    ran: list[dict[str, Any]] = []

    def run(cell: dict[str, Any]) -> tuple[float, float]:
        ran.append(cell)
        return 9.0, 20.0

    out = nearby([top], 10.0, lambda c: None, run, lambda: False)
    assert ran == [{"bandPct": 36}]
    assert [c["skipped"] for c in out["cells"]] == [None, "outside the allowed range"]
    assert out["cells"][0]["keptPct"] == 90.0 and out["verdict"] == "solid" and out["mode"] == "grid"
    assert out["settings"] == [{"key": "bandPct", "label": "Drift band", "value": 45}] and out["keepPct"] == 70.0

    out = nearby([BAND], 10.0, lambda c: "not allowed" if c["bandPct"] == 30 else None, run, lambda: False)
    assert [c["skipped"] for c in out["cells"]] == [None, "not allowed"]
    out = nearby([BAND], 10.0, lambda c: None, lambda c: "trades too often to test", lambda: False)
    assert [c["skipped"] for c in out["cells"]] == ["trades too often to test"] * 2 and out["verdict"] == "none"
    out = nearby([BAND], 10.0, lambda c: None, run, lambda: True)
    assert [c["skipped"] for c in out["cells"]] == ["out of time"] * 2
    assert nearby([], 10.0, lambda c: None, run, lambda: False)["verdict"] == "none"


# ------------------------------------------------------------------------------------------- in Test it first


def flat_spy() -> list[stocktest.Day]:
    return series(weekdays(date(2023, 1, 2), END), lambda i: 100.0)


ALL_SPY = {"holdings": [{"symbol": "SPY", "pct": 100}], "bandPct": 25}


def test_fees_double_costs_exactly_twice_on_flat_prices() -> None:
    """Flat prices: the only loss is the first buy's cost, so at 2x the mix loses twice as much (to the cent's
    rounding)."""
    result = stocktest.run_test(ALL_SPY, {"SPY": flat_spy()}, END)
    lost1 = result["startUsd"] - result["mix"]["endUsd"]
    lost2 = result["startUsd"] - result["doubleCosts"]["mix"]["endUsd"]
    assert lost1 > 0 and lost2 == pytest.approx(2 * lost1, abs=0.02)
    assert result["doubleCosts"]["costBps"] == 2 * result["costBps"]
    assert result["doubleCosts"]["trades"] == result["trades"]


def test_a_rule_with_no_trades_is_unchanged_at_double_costs() -> None:
    spy = series(RISING, lambda i: 100 + i * 0.05)
    never = rule("buy_at_price", ["SPY"], {"usd": 500, "price": 50, "stopLossPct": 10}, 1000)
    result = stocktest.run_rule_test(never, {"SPY": spy}, END)
    assert result["trades"] == 0 and result["doubleCosts"]["mix"] == result["mix"]
    assert result["range"]["typicalYearlyPct"] == 0 and result["range"]["worstDropPct"] == 0
    # Nearby: two settings to nudge (the price and the stop-loss), so a 3 x 3 grid; the amount in USD is not nudged.
    near = result["nearby"]
    assert near["mode"] == "grid" and [s["key"] for s in near["settings"]] == ["price", "stopLossPct"]
    assert len(near["cells"]) == 8 and near["verdict"] == "no_gain"


def test_a_mix_s_nearby_grid_nudges_the_band_and_the_guard() -> None:
    mix = {"holdings": [{"symbol": "SPY", "pct": 100}], "bandPct": 25, "protectPct": 50, "dropGuardPct": 10}
    knobs = stocktest.mix_knobs(stocktest.prepare(mix, {"SPY": flat_spy(), "BIL": flat_spy()}, END).settings)
    assert [(k.key, k.value) for k in knobs] == [("bandPct", 25), ("dropGuardPct", 10)]
    points = stocktest.mix_knobs({"bandPct": 25, "bandPoints": 10, "dropGuardPct": 0})
    assert [(k.key, k.value) for k in points] == [("bandPoints", 10)]


def test_extras_off_gives_the_old_result() -> None:
    result = stocktest.run_test(ALL_SPY, {"SPY": flat_spy()}, END, extras=False)
    assert not {"range", "doubleCosts", "nearby"} & set(result)


def test_a_nudged_rule_the_settings_refuse_is_skipped() -> None:
    """Buy the dip refuses "Use at most" under "Each buy": nudging them apart can make a neighbour it refuses."""
    r = {"template": "buy_the_dip", "symbols": ["SPY"], "allocationUsd": 1000,
         "params": {"dropPct": 5, "lookbackDays": 20, "buyPctOfCash": 50, "furtherDropPct": 5, "maxPctOfCash": 50,
                    "stopLossPct": 10}}
    full = stocktest.stock_rules.validate(r)
    assert isinstance(stocktest._rule_check(full, {"maxPctOfCash": 40}), str)
    assert isinstance(stocktest._rule_check(full, {"maxPctOfCash": 60}), dict)


def test_the_extras_annualise_over_the_exact_span_not_the_rounded_one() -> None:
    """A rising SPY over about four years: at double costs the mix can't do better than at normal costs, which a
    rounded span could make it seem to."""
    spy = series(RISING, lambda i: 100 + i * 0.05)
    result = stocktest.run_test(ALL_SPY, {"SPY": spy}, END)
    assert result["years"] != (RISING[-1] - stocktest.prepare(ALL_SPY, {"SPY": spy}, END).sessions[0]).days / 365.25
    assert result["doubleCosts"]["mix"]["endUsd"] < result["mix"]["endUsd"]
    assert result["doubleCosts"]["mix"]["yearlyPct"] <= result["mix"]["yearlyPct"]
