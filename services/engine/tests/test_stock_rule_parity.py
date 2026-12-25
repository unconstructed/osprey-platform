"""Parity for stock rules (plan 10.5): Test it first's Nautilus backtest (RuleTestStrategy) decides exactly as a plain
loop that calls stock_rules.decide() session by session on the same prices and costs, and both match the frozen
decisions. The live engine calls the same decide(), open_lots() and holding_cost().

Fixtures (tests/fixtures), made by `uv run python tests/test_stock_rule_parity.py` and committed:
- stock-daily.json: test_stock_parity.py's seeded synthetic prices (not real prices), used as they are.
- stock-rule-decisions.json: each case's decisions, [session, [action, ...]]. A change to decide() that moves any of
  them shows up here; regenerate only when the change is meant."""

from __future__ import annotations

import json
import sys
from collections import Counter, deque
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from typing import Any

import pytest
from osprey_strategies import stock_rules
from test_stock_parity import END, load_daily

from osprey_engine.stocktest import (
    START_USD,
    Plan,
    RuleTestStrategy,
    backtest,
    fee_of,
    prepare_rule,
    rule_sell_qty,
    rule_start_usd,
    size_buys,
)

DECISIONS = Path(__file__).parent / "fixtures" / "stock-rule-decisions.json"
CASES: dict[str, dict[str, Any]] = {
    "buy-the-dip-spy-vxus": {"template": "buy_the_dip", "symbols": ["SPY", "VXUS"],
                             "params": {"stopLossPct": 15, "takeProfitPct": 20}, "allocationUsd": 2000},
    "price-drop-spy": {"template": "price_drop", "symbols": ["SPY"],
                       "params": {"usd": 150, "dropPct": 4, "windowDays": 5, "maxRunsPer30d": 3, "stopLossPct": 20,
                                  "takeProfitPct": 25},
                       "allocationUsd": 1000},
    "buy-at-price-spy": {"template": "buy_at_price", "symbols": ["SPY"],
                         "params": {"usd": 500, "price": 190, "stopLossPct": 25}, "allocationUsd": 600},
    "take-profit-spy-vxus": {"template": "take_profit", "symbols": ["SPY", "VXUS"],
                             "params": {"risePct": 20, "sellPct": 25}},
    "trailing-stop-spy": {"template": "trailing_stop", "symbols": ["SPY"], "params": {"trailPct": 12}},
}

Decision = tuple[str, list[dict[str, Any]]]


@dataclass
class Run:
    decisions: list[Decision]
    values: list[float]
    fills: list[dict[str, Any]]  # every filled order, yours included


def _cents(x: float) -> float:
    """Money to the cent, half away from zero, as Nautilus makes it from a float."""
    return float(Decimal(x * 100).quantize(Decimal(1), rounding=ROUND_HALF_UP)) / 100


def cost(sym: str, qty: float, price: float) -> float:
    """A fill's cost as Nautilus books it: the fee on the notional rounded to the cent, rounded to the cent. (Rules
    trade round amounts, so a fee of exactly half a cent comes up, unlike in the mixes' parity.)"""
    return _cents(_cents(qty * price) * fee_of(sym))


def reference(plan: Plan) -> Run:
    """A plain loop: decide() after each close, with facts as the API builds them; at the next open, sells by shares
    (rule_sell_qty) and then buys sized to the cash, each at the open with its cost. A Take profit or Trailing stop
    starts by buying START_USD of its shares, split equally, at the second session's open."""
    r = plan.settings
    rule = {"template": r["template"], "symbols": list(r["symbols"]), "params": dict(r["params"]),
            "since": plan.sessions[0].isoformat()}
    buys_rule = stock_rules.TEMPLATES[r["template"]].buys
    cash = rule_start_usd(r)
    shares: dict[str, float] = {}
    seen = {sym: deque(plan.history[sym], maxlen=stock_rules.SESSIONS) for sym in rule["symbols"]}
    record: list[dict[str, Any]] = []
    own: list[dict[str, Any]] = []
    state: dict[str, Any] = {}
    waiting: list[stock_rules.RuleAction] = []
    setup: list[tuple[str, float]] = []
    out = Run([], [], record)
    for i, session in enumerate(plan.sessions):
        day = session.isoformat()
        opens = {sym: plan.opens[sym][i] for sym in plan.symbols}
        for a in waiting:
            qty = rule_sell_qty(a, shares.get(a.symbol, 0.0)) if a.side == "sell" else 0.0
            if qty <= 0:
                continue
            cash += qty * opens[a.symbol] - cost(a.symbol, qty, opens[a.symbol])
            shares[a.symbol] -= qty
            if shares[a.symbol] <= 0:
                del shares[a.symbol]
            fill = {"id": f"{day}-sell-{a.symbol}", "symbol": a.symbol, "side": "sell", "qty": qty,
                    "price": opens[a.symbol], "day": day}
            if a.lots is not None:
                fill["lots"] = list(a.lots)
            record.append(fill)
            own.append(fill)
        refs = {a.symbol: list(a.ref) for a in waiting if a.side == "buy" and a.ref is not None}
        buys = [*setup, *((a.symbol, a.usd) for a in waiting if a.side == "buy" and a.usd)]
        for sym, qty in size_buys(buys, cash, opens).items():
            cash -= qty * opens[sym] + cost(sym, qty, opens[sym])
            shares[sym] = shares.get(sym, 0.0) + qty
            fill = {"id": f"{day}-buy-{sym}", "symbol": sym, "side": "buy", "qty": qty, "price": opens[sym],
                    "day": day}
            if sym in refs:
                fill["ref"] = refs[sym]
            record.append(fill)
            if not setup:  # the setup's buys are your own shares, not the rule's
                own.append(fill)
        waiting, setup = [], []
        closes = {sym: plan.closes[sym][i] for sym in plan.symbols}
        out.values.append(cash + sum(q * closes[s] for s, q in shares.items()))
        for sym, q in seen.items():
            q.append((day, closes[sym]))
        if i == 0 and not buys_rule:
            setup = [(sym, START_USD / len(rule["symbols"])) for sym in rule["symbols"]]
            continue
        if buys_rule:
            facts: dict[str, Any] = {"cash": cash, "shares": dict(shares), "fills": own}
        else:
            facts = {"fills": own, "yours": {sym: {"qty": shares.get(sym, 0.0),
                                                   "paid": stock_rules.holding_cost(record, sym)}
                                             for sym in rule["symbols"]}}
        decision = stock_rules.decide(rule, {sym: list(q) for sym, q in seen.items()}, state, facts, day)
        state, waiting = decision.state, list(decision.actions)
        if decision.actions:
            out.decisions.append((day, [a.to_json() for a in decision.actions]))
    return out


def frozen() -> dict[str, list[list[Any]]]:
    return json.loads(DECISIONS.read_text())


@pytest.mark.parametrize("name", list(CASES))
def test_rule_backtest_decides_like_the_reference_and_the_frozen_decisions(name: str) -> None:
    plan = prepare_rule(CASES[name], load_daily(), END)
    expected = reference(plan)
    strategy = backtest(plan, RuleTestStrategy, rule_start_usd(plan.settings))
    assert isinstance(strategy, RuleTestStrategy)
    assert strategy.errors == [] and strategy.problems == []
    assert strategy.rule_decisions == expected.decisions
    assert [list(d) for d in expected.decisions] == frozen()[name]
    # The fills decide() was given are the reference's, and the values agree to well under a cent a session.
    assert strategy.record == expected.fills
    assert len(strategy.values) == len(expected.values) == len(plan.sessions)
    assert max(abs(a - b) for a, b in zip(strategy.values, expected.values, strict=True)) < 0.005


def actions(name: str) -> list[tuple[str, dict[str, Any]]]:
    return [(day, a) for day, acts in frozen()[name] for a in acts]


def test_the_frozen_decisions_cover_each_rule() -> None:
    plan = prepare_rule(CASES["buy-the-dip-spy-vxus"], load_daily(), END)
    assert plan.sessions[0] == date(2016, 12, 12) and plan.sessions[-1] == END and plan.short == []
    assert {sym: len(h) for sym, h in plan.history.items()} == {"SPY": 240, "VXUS": 240}  # before the first session

    dip = actions("buy-the-dip-spy-vxus")
    labels = Counter(a["label"] for _, a in dip)
    # one sale of every lot at once, so far fewer sales than buys
    assert labels["dip buy"] > 20 and labels["stop-loss"] > 5 and labels["take-profit"] > 3
    assert {a["symbol"] for _, a in dip} == {"SPY", "VXUS"}
    assert any("Buy 3 of this dip" in a["why"] for _, a in dip)  # buys again at each further fall
    assert any(len(a["lots"]) > 1 for _, a in dip if a["side"] == "sell")  # one sell for every lot at its exit
    assert dip[0][0] == "2016-12-12"  # the first look already sees the closes before the test

    drop = actions("price-drop-spy")
    buys = sorted(date.fromisoformat(day) for day, a in drop if a["side"] == "buy")
    most = max(sum(1 for b in buys if d - timedelta(days=30) < b <= d) for d in buys)
    assert most == 3  # at most 3 buys in 30 days
    usd = [a["usd"] for _, a in drop if a["side"] == "buy"]
    assert max(usd) == 150.0 and min(usd) < 150  # the last buys get what is left of its money

    # Buy at a price buys once: after its stop-loss SPY stays below the price for months, and it doesn't buy again.
    at_price = actions("buy-at-price-spy")
    assert [(a["side"], a["label"]) for _, a in at_price] == [("buy", "buy at your price"), ("sell", "stop-loss")]
    assert at_price[1][1]["lots"] == [f"{date(2018, 10, 18).isoformat()}-buy-SPY"]

    take = actions("take-profit-spy-vxus")
    assert {a["label"] for _, a in take} == {"take profit"} and {a["pct"] for _, a in take} == {25}
    assert sum("it last sold at" in a["why"] for _, a in take) >= 3  # each further rise sells again

    trail = actions("trailing-stop-spy")
    assert [(a["label"], a["pct"]) for _, a in trail] == [("trailing stop", 100)]  # all of it, then nothing left


def write_fixtures() -> None:
    bars = load_daily()
    out = {name: [list(d) for d in reference(prepare_rule(rule, bars, END)).decisions] for name, rule in CASES.items()}
    DECISIONS.write_text("{\n" + ",\n".join(
        f"{json.dumps(name)}: [\n" + ",\n".join(json.dumps(d, separators=(",", ":")) for d in rows) + "\n]"
        for name, rows in out.items()) + "\n}\n")


if __name__ == "__main__":
    if sys.argv[1:]:
        sys.exit("usage: uv run python tests/test_stock_rule_parity.py (remakes stock-rule-decisions.json)")
    write_fixtures()
