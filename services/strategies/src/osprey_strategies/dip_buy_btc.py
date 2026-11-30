"""Placeholder: buys BTC after a fall from its recent high, sells on a bounce or a stop-loss."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Any

from .base import Bar, Decision, Setting, StrategySpec, apply_guardrails, pct_text, validate_settings

SPEC = StrategySpec(
    slug="dip-buy-btc",
    name="BTC dip buyer",
    level="balanced",
    summary="Buys BTC after it falls from its recent high and sells on a bounce or a stop-loss. "
    "Placeholder, not tested by the lab.",
    how_it_works=(
        "Waits in cash and watches BTC's highest price over the last hours.",
        "When BTC falls far enough below that high, it buys BTC with part of the money.",
        "It sells once BTC is up by the take-profit amount, or down by the stop-loss amount.",
    ),
    risks=(
        "BTC can keep falling after a dip. The stop-loss limits the loss but can sell near a low.",
        "Fast markets can move past the take-profit or stop-loss before it trades.",
        "Placeholder settings, not tested by the lab. No backtest yet.",
    ),
    coins=("BTC",),
    settings=(
        Setting("dropPct", "Fall to buy", "Buy BTC after it falls this much from its recent high.", "%",
                (2, 3, 5, 8), 3),
        Setting("buySharePct", "Amount to buy",
                "How much of the money to put into BTC on a dip (at most 70% at the Balanced level).", "%",
                (25, 50, 75), 50),
        Setting("takeProfitPct", "Take profit at", "Sell BTC once it is up this much from the buy price.", "%",
                (2, 3, 5, 8), 3),
        Setting("stopLossPct", "Stop-loss at", "Sell BTC if it falls this much below the buy price.", "%",
                (2, 3, 5, 8), 3),
        Setting("lookbackHours", "Recent high over", "How many hours back to look for BTC's recent high.", "hours",
                (6, 24, 72), 24),
    ),
    history_hours=72,
)


def decide(
    history: Mapping[str, Sequence[Bar]], settings: Mapping[str, Any], state: dict[str, Any], now: datetime
) -> Decision | None:
    s = validate_settings(SPEC, settings)
    bars = history.get("BTC")
    if not bars:
        return None
    first = not state
    if first:
        state.update(in_position=False, entry_price=None, exit_t=None)
    last = bars[-1]
    price = last.close

    if state["in_position"]:
        entry = state["entry_price"]
        change = (price / entry - 1) * 100
        if change >= s["takeProfitPct"]:
            reason = f"BTC rose {change:.1f}% since the buy at ${entry:,.0f}, so it took the profit"
        elif change <= -s["stopLossPct"]:
            reason = f"BTC fell {-change:.1f}% since the buy at ${entry:,.0f}, so the stop-loss sold it"
        else:
            return None
        state.update(in_position=False, entry_price=None, exit_t=last.t)
        return Decision({"BTC": 0.0}, reason)

    hours = s["lookbackHours"]
    start = now.timestamp() - hours * 3600
    exit_t = state["exit_t"]
    # After a sell, only prices since then count, so it waits for a fresh fall instead of buying straight back.
    window = [b for b in bars if b.t >= start and (exit_t is None or b.t > exit_t)]
    if window:
        high = max(b.high for b in window)
        drop = (1 - price / high) * 100
        if drop >= s["dropPct"]:
            targets = apply_guardrails({"BTC": s["buySharePct"] / 100}, SPEC.level)
            state.update(in_position=True, entry_price=price, exit_t=None)
            reason = (f"BTC fell {drop:.1f}% from its {hours}-hour high of ${high:,.0f}, "
                      f"so it bought BTC with {pct_text(targets['BTC'])} of the money")
            return Decision(targets, ("Starting position: " if first else "") + reason)
    if first:
        return Decision({"BTC": 0.0}, f"Starting position: all cash, waiting for BTC to fall {s['dropPct']}% "
                                      f"from its {hours}-hour high")
    return None
