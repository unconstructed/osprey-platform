"""Buys BTC after a fall from its recent high, sells on a bounce or (when it is on) a stop-loss. The stop-loss is off
unless the customer turns it on (owner, 2026-12-05: selling everything and buying back stacks up fees). A stand-in for
the alpha, not a lab-approved strategy."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Any

from .base import Bar, Decision, Setting, StrategySpec, apply_guardrails, pct_text, validate_settings

SPEC = StrategySpec(
    slug="dip-buy-btc",
    name="BTC dip buyer",
    level="balanced",
    summary="Waits in cash, buys BTC after it falls from its recent high, and sells when it bounces back.",
    how_it_works=(
        "Waits in cash and watches BTC's highest price over the last hours.",
        "When BTC falls far enough below that high, it buys BTC with part of the money.",
        "It sells all of that BTC once the price is up by the take-profit amount.",
        "If the stop-loss is on, it also sells all of it when the price is down that much, then waits for a new fall.",
    ),
    risks=(
        "BTC can keep falling after a dip. With the stop-loss off it holds through the fall; your loss limit is what "
        "pauses it.",
        "A stop-loss limits the loss but can sell near a low, and buying back in pays fees again.",
        "Every buy and every sell pays a fee, so a tight take-profit or stop-loss that trades often costs more.",
        "Fast markets can move past the take-profit or stop-loss before it trades.",
    ),
    coins=("BTC",),
    settings=(
        Setting("dropPct", "Fall to buy", "Buy BTC after it falls this much from its recent high.", "%",
                (2, 3, 5, 8), 3, 1, 50),
        Setting("buySharePct", "Amount to buy",
                "How much of the money to put into BTC on a dip (at most 70% at the Balanced level).", "%",
                (25, 50, 75), 50, 5, 100),
        Setting("takeProfitPct", "Take profit at",
                "Sell BTC once it is up this much from the buy price. At least 2%, so the fees on the buy and the "
                "sell (about 0.6%) don't take most of the gain.", "%",
                (2, 3, 5, 8), 3, 2, 100),
        Setting("stopLossPct", "Stop-loss at",
                "Off unless you set it. Sells BTC if it falls this much below the buy price (at least 2%); 0 keeps "
                "it off, and it then holds through a fall and only the loss limit pauses it.", "%",
                (0, 3, 5, 8), 0, 2, 50, off=True),
        Setting("lookbackHours", "Recent high over", "How many hours back to look for BTC's recent high.", "hours",
                (6, 24, 72), 24, 1, 72),
    ),
    history_hours=72,
)


def state_holding(bought: Mapping[str, float]) -> dict[str, Any]:
    """decide()'s state for money that already holds what `bought` says (coin -> the price it was last bought at).
    For a customer who followed the model account and then changes a setting: the BTC they hold stays a position,
    with take-profit and stop-loss measured from that buy, instead of a fresh start that sells it all."""
    entry = bought.get("BTC")
    return {"in_position": entry is not None, "entry_price": entry, "exit_t": None}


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
        elif s["stopLossPct"] > 0 and change <= -s["stopLossPct"]:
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
