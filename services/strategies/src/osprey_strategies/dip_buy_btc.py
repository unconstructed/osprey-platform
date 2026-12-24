"""Buys BTC after a fall from its recent high, at once or in chunks as it keeps falling (owner, 2026-12-24: "keep
buying in chunks if its falling up to a set cash amount"), and sells on a bounce or (when it is on) a stop-loss, both
measured from the average price paid. The stop-loss is off
unless the customer turns it on (owner, 2026-12-05: selling everything and buying back stacks up fees). A stand-in for
the alpha, not a lab-approved strategy."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import datetime
from itertools import takewhile
from typing import Any

from .base import Bar, Decision, Setting, StrategySpec, apply_guardrails, pct_text, validate_settings

# The customer picks any look-back up to this (owner, 2026-12-24). The engine loads this much history when it starts:
# 90 days of 5-minute bars is about 90 requests, under a minute.
MAX_LOOKBACK_HOURS = 90 * 24

SPEC = StrategySpec(
    slug="dip-buy-btc",
    name="BTC dip buyer",
    level="balanced",
    summary="Buys BTC when it dips. Sells when it bounces back.",
    how_it_works=(
        "Waits in cash and watches BTC's recent high.",
        "When BTC falls far enough below it, it buys: once, or in chunks if BTC keeps falling. You choose.",
        "When BTC is up enough from the average price it paid, it sells all the BTC it bought.",
        "If the stop-loss is on, a big enough fall sells it all too. Then it waits for the next dip.",
    ),
    risks=(
        "BTC can keep falling after it buys. With the stop-loss off, it holds on.",
        "A stop-loss can sell near the low.",
        "Every buy and sell pays a fee, so trading often costs more.",
        "Fast markets can jump past your sell price.",
    ),
    coins=("BTC",),
    settings=(
        Setting("dropPct", "Fall to buy", "How far BTC must fall from its recent high.", "%",
                (2, 3, 5, 8), 3, 1, 50),
        Setting("buySharePct", "Most to spend",
                "Share of the money you put in, 70% at most. The rest stays cash.", "%",
                (25, 50, 70), 50, 5, 100),
        Setting("buyCount", "Split into", "1 buys it all at once. More keeps buying in equal chunks as BTC falls.",
                "buys", (1, 3, 5, 10), 1, 1, 20),
        Setting("nextDropPct", "Fall between buys", "How far BTC must fall from the last buy to buy again.", "%",
                (1, 2, 3, 5), 3, 1, 50),
        Setting("takeProfitPct", "Take profit at",
                "Sells all of it once BTC is this far above its average buy price.", "%",
                (2, 3, 5, 8), 3, 2, 100),
        Setting("stopLossPct", "Stop-loss at",
                "Sells all of it if BTC falls this far below its average buy price.", "%",
                (0, 3, 5, 8), 0, 2, 50, off=True),
        Setting("lookbackHours", "Look-back period", "How far back it looks for BTC's recent high.", "hours",
                (6, 24, 72, 168), 24, 1, MAX_LOOKBACK_HOURS),
    ),
    history_hours=MAX_LOOKBACK_HOURS,
)


def state_holding(bought: Mapping[str, float]) -> dict[str, Any]:
    """decide()'s state for money that already holds what `bought` says (coin -> the price it was last bought at).
    For a customer who followed the model account and then changes a setting: the BTC they hold stays a position,
    with take-profit and stop-loss measured from that buy, instead of a fresh start that sells it all. How much of
    the money it spent isn't known, so it counts as all of it: chunks start with the next dip."""
    entry = bought.get("BTC")
    return {"in_position": entry is not None, "entry_price": entry, "exit_t": None}


def _buy(state: dict[str, Any], price: float, total: float, count: int) -> tuple[dict[str, float], float]:
    """Makes the next buy: an equal chunk of `total`, never more than what is left of it. The state follows the money
    since the first buy (all of it = 1): `spent` on BTC, and the BTC it bought (`units`). Returns the target, BTC's
    share of what the money is worth now, that makes the trade exactly this chunk; and the chunk."""
    chunk = min(total / count, total - state["spent"])
    state["spent"] += chunk
    state["units"] += chunk / price
    state.update(in_position=True, entry_price=state["spent"] / state["units"], last_buy=price,
                 buys=state["buys"] + 1, exit_t=None)
    held = state["units"] * price
    return apply_guardrails({"BTC": held / (1 - state["spent"] + held)}, SPEC.level), chunk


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
    total = apply_guardrails({"BTC": s["buySharePct"] / 100}, SPEC.level)["BTC"]
    count = s["buyCount"]

    if state["in_position"]:
        entry = state["entry_price"]
        change = (price / entry - 1) * 100
        since = f"the buy at ${entry:,.0f}" if state.get("buys", 1) == 1 else f"its average buy price of ${entry:,.0f}"
        if change >= s["takeProfitPct"]:
            reason = f"BTC rose {change:.1f}% since {since}, so it took the profit"
        elif s["stopLossPct"] > 0 and change <= -s["stopLossPct"]:
            reason = f"BTC fell {-change:.1f}% since {since}, so the stop-loss sold it"
        else:
            # No "spent": bought before chunks existed, or by the model account (state_holding): all of it is spent.
            if total - state.get("spent", total) < 0.0001:
                return None
            fell = (1 - price / state["last_buy"]) * 100
            if fell < s["nextDropPct"]:
                return None
            targets, chunk = _buy(state, price, total, count)
            return Decision(targets, f"BTC fell another {fell:.1f}% since the last buy, so it made buy "
                                     f"{state['buys']} with {pct_text(chunk)} of the money")
        state.update(in_position=False, entry_price=None, exit_t=last.t)
        return Decision({"BTC": 0.0}, reason)

    hours = s["lookbackHours"]
    start = now.timestamp() - hours * 3600
    exit_t = state["exit_t"]
    # After a sell, only prices since then count, so it waits for a fresh fall instead of buying straight back.
    # Newest first, so a short look-back never reads all 90 days.
    recent = takewhile(lambda b: b.t >= start and (exit_t is None or b.t > exit_t), reversed(bars))
    high = max((b.high for b in recent), default=None)
    if high is not None:
        drop = (1 - price / high) * 100
        if drop >= s["dropPct"]:
            state.update(spent=0.0, units=0.0, buys=0)
            targets, chunk = _buy(state, price, total, count)
            reason = (f"BTC fell {drop:.1f}% from its {hours}-hour high of ${high:,.0f}, "
                      + (f"so it bought BTC with {pct_text(chunk)} of the money" if count == 1 else
                         f"so it made buy 1 of {count} with {pct_text(chunk)} of the money"))
            return Decision(targets, ("Starting position: " if first else "") + reason)
    if first:
        return Decision({"BTC": 0.0}, f"Starting position: all cash, waiting for BTC to fall {s['dropPct']}% "
                                      f"from its {hours}-hour high")
    return None
