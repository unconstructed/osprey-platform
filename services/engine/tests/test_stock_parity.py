"""Parity (plan 10.5): Test it first's Nautilus backtest decides exactly as a plain simulator that calls decide()
directly, session by session, on the same prices and costs; and both match the frozen decisions.

Fixtures (tests/fixtures), made by `uv run python tests/test_stock_parity.py` and committed:
- stock-daily.json: seeded synthetic daily prices for SPY, VXUS, BND and BIL, about 11 years, with a 2008-like
  fall and a 2020-like fall. Not real prices.
- stock-mix-decisions.json: the decisions for each Osprey stock mix and one own mix with the drop guard on. A change
  to decide() that moves any of them shows up here; regenerate only when the change is meant."""

from __future__ import annotations

import json
import math
import random
import sys
from collections import deque
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import pytest
from osprey_strategies import stock_mix

from osprey_engine.stocktest import (
    SPY_SESSIONS,
    START_USD,
    Day,
    Plan,
    backtest,
    book_view,
    fee_of,
    parse_bars,
    prepare,
    size_buys,
)

FIXTURES = Path(__file__).parent / "fixtures"
DAILY = FIXTURES / "stock-daily.json"
DECISIONS = FIXTURES / "stock-mix-decisions.json"
END = date(2026, 12, 11)
OWN = {  # an own mix with the drop guard on, cash left over and a tight band
    "holdings": [{"symbol": "SPY", "pct": 55}, {"symbol": "VXUS", "pct": 20}, {"symbol": "BND", "pct": 20}],
    "protectPct": 50,
    "dropGuardPct": 12,
    "bandPct": 10,
}
# The Osprey mixes as version 1 ran them: placeholder shares, the trend switch on, the monthly rebalance and the 25%
# drift band. Running v1 and v2 mixes and own mixes still trade this way, so the engine stays checked on it. And
# version 3, the lab's mixes: checked once a month, traded back past 5 points.
V1 = {
    "stocks-cash-first": ((("SPY", 21), ("VXUS", 9), ("BND", 50), ("BIL", 20)), 100),
    "stocks-steady": ((("SPY", 35), ("VXUS", 15), ("BND", 40), ("BIL", 10)), 75),
    "stocks-balanced": ((("SPY", 49), ("VXUS", 21), ("BND", 25), ("BIL", 5)), 50),
    "stocks-bold": ((("SPY", 60), ("VXUS", 25), ("BND", 10), ("BIL", 5)), 25),
    "stocks-explorer": ((("SPY", 66), ("VXUS", 29), ("BIL", 5)), 0),
}
CASES = {
    **{slug: {"holdings": [{"symbol": s, "pct": p} for s, p in h], "protectPct": protect, "dropGuardPct": 0,
              "bandPct": 25} for slug, (h, protect) in V1.items()},
    **{f"{m.slug}-v3": m.settings for m in stock_mix.STOCK_MIXES},
    "own-with-drop-guard": OWN,
}

Decision = tuple[str, dict[str, float], str]


def make_daily() -> dict[str, Any]:
    """Seeded synthetic prices on weekdays from 2015-12-01 to END: SPY (with the two falls), VXUS (moves with SPY),
    BND (calm, falls in 2022) and BIL (T-bills: a steady climb)."""
    rng = random.Random(20261214)
    days = []
    d = date(2015, 12, 1)
    while d <= END:
        if d.weekday() < 5 and (d.month, d.day) not in ((1, 1), (12, 25), (7, 4)):
            days.append(d)
        d += timedelta(days=1)

    def push(day: date) -> float:
        """Extra daily drift: a 2008-like fall (2018-02 to 2019-03, about -50%, back by 2020-01) and a 2020-like
        crash (late Feb to late Mar 2020, about -34%, back by August)."""
        if date(2018, 2, 1) <= day < date(2019, 3, 9):
            return -0.0026
        if date(2019, 3, 9) <= day < date(2020, 1, 20):
            return 0.0029
        if date(2020, 2, 20) <= day < date(2020, 3, 24):
            return -0.017
        if date(2020, 3, 24) <= day < date(2020, 8, 10):
            return 0.0042
        return 0.0
    prices = {"SPY": 205.0, "VXUS": 48.0, "BND": 80.0, "BIL": 91.0}
    out: dict[str, Any] = {"dates": [x.isoformat() for x in days], "open": {}, "close": {}}
    for sym in prices:
        out["open"][sym], out["close"][sym] = [], []
    for day in days:
        market = rng.gauss(0.0004, 0.0095) + push(day)
        moves = {
            "SPY": market,
            "VXUS": 0.85 * market + rng.gauss(-0.0001, 0.006),
            "BND": rng.gauss(0.00012 if day.year != 2022 else -0.0006, 0.0028),
            "BIL": 0.00008 + rng.gauss(0, 0.00004),
        }
        for sym, move in moves.items():
            gap = rng.gauss(0, 0.002 if sym in ("SPY", "VXUS") else 0.0005)
            open_ = prices[sym] * (1 + gap)
            prices[sym] = open_ * (1 + move)
            out["open"][sym].append(round(open_, 2))
            out["close"][sym].append(round(prices[sym], 2))
    return out


def load_daily() -> dict[str, list[Day]]:
    raw = json.loads(DAILY.read_text())
    rows = {
        sym: [[d, o, max(o, c), min(o, c), c] for d, o, c in zip(raw["dates"], raw["open"][sym], raw["close"][sym],
                                                                  strict=True)]
        for sym in raw["open"]
    }
    return parse_bars(rows)  # the API's shape, as engine-stocks gets it


def reference(plan: Plan) -> tuple[list[Decision], list[float]]:
    """A plain simulator: decide() after each close on the book at that close; at the next open, sells by
    plan_legs and then buys sized to the cash, each at the open with its cost (rounded to the cent)."""
    cash = START_USD
    shares: dict[str, float] = {}
    state: dict[str, Any] = {}
    spy = deque(plan.warm_up[-SPY_SESSIONS:], maxlen=SPY_SESSIONS)
    pending: dict[str, float] | None = None
    decisions: list[Decision] = []
    values: list[float] = []
    for i, day in enumerate(plan.sessions):
        if pending is not None:
            opens = {sym: plan.opens[sym][i] for sym in plan.symbols}
            legs = stock_mix.plan_legs(pending, shares, opens, cash)
            for leg in legs:
                if leg.side == "sell" and leg.qty is not None:
                    amount = leg.qty * opens[leg.symbol]
                    cash += amount - round(amount * fee_of(leg.symbol), 2)
                    shares[leg.symbol] -= leg.qty
                    if shares[leg.symbol] <= 0:
                        del shares[leg.symbol]
            buys = [(leg.symbol, leg.usd) for leg in legs if leg.side == "buy"]
            for sym, qty in size_buys(buys, cash, opens).items():
                amount = qty * opens[sym]
                cash -= amount + round(amount * fee_of(sym), 2)
                shares[sym] = shares.get(sym, 0.0) + qty
        closes = {sym: plan.closes[sym][i] for sym in plan.symbols}
        spy.append(closes[stock_mix.BENCHMARK])
        weights, value = book_view(shares, cash, closes)
        values.append(cash + sum(q * closes[s] for s, q in shares.items()))
        decision = stock_mix.decide(list(spy), plan.settings, state, weights, value, day)
        state, pending = decision.state, decision.targets
        if decision.targets is not None and decision.reason is not None:
            decisions.append((day.isoformat(), dict(decision.targets), decision.reason))
    return decisions, values


def frozen() -> dict[str, list[list[Any]]]:
    return json.loads(DECISIONS.read_text())


@pytest.mark.parametrize("name", list(CASES))
def test_backtest_decides_like_the_reference_and_the_frozen_decisions(name: str) -> None:
    plan = prepare(CASES[name], load_daily(), END)
    expected, values = reference(plan)
    strategy = backtest(plan)
    assert strategy.errors == [] and strategy.problems == []
    assert strategy.decisions == expected
    assert [list(d) for d in expected] == frozen()[name]
    # Nautilus's account and the reference's book agree to well under a cent a session.
    assert len(strategy.values) == len(values)
    assert max(abs(a - b) for a, b in zip(strategy.values, values, strict=True)) < 0.005


def test_the_fixture_has_falls_that_move_the_mixes() -> None:
    plan = prepare(OWN, load_daily(), END)
    assert plan.sessions[0] == date(2016, 12, 12) and plan.sessions[-1] == END and plan.short == []
    decisions = frozen()
    reasons = [r for _, _, r in decisions["own-with-drop-guard"]]
    assert any(r.startswith("Your mix fell") for r in reasons)  # the drop guard engages ...
    assert any("drop guard lets go" in r for r in reasons)  # ... and lets go after 20 sessions above the average
    assert any("drifted" in r for r in reasons)
    for slug in ("stocks-steady", "stocks-bold"):
        steady = [r for _, _, r in decisions[slug]]
        assert any("closed below its 200-day average" in r for r in steady)
        assert any("closed above its 200-day average" in r for r in steady)
        assert sum(r.startswith("Monthly rebalance") for r in steady) > 60
    explorer = [r for _, _, r in decisions["stocks-explorer"]]
    assert not any("200-day" in r for r in explorer)  # no gain protection
    for m in stock_mix.STOCK_MIXES:  # version 3: a start, then only monthly checks past 5 points, rare
        v3 = [r for _, _, r in decisions[f"{m.slug}-v3"]]
        assert v3[0].startswith("Starting position") and all(r.startswith("Monthly check: ") for r in v3[1:])
        assert len(v3) <= 15  # 10 years
    spy = [b.close for b in load_daily()["SPY"]]
    worst = max(1 - min(spy[i:]) / max(spy[: i + 1]) for i in range(0, len(spy), 20))
    assert 0.45 < worst < 0.7 and all(math.isfinite(x) for x in spy)


def write_fixtures(which: list[str]) -> None:
    if "daily" in which:
        DAILY.write_text(json.dumps(make_daily(), separators=(",", ":")) + "\n")
    if "decisions" in which:
        bars = load_daily()
        out = {name: [list(d) for d in reference(prepare(s, bars, END))[0]] for name, s in CASES.items()}
        DECISIONS.write_text("{\n" + ",\n".join(
            f"{json.dumps(name)}: [\n" + ",\n".join(json.dumps(d, separators=(",", ":")) for d in rows) + "\n]"
            for name, rows in out.items()) + "\n}\n")


if __name__ == "__main__":
    write_fixtures(sys.argv[1:] or ["decisions"])  # `daily` remakes the prices too (they are frozen: avoid it)
