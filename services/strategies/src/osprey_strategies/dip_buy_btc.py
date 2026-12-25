"""Buys BTC every time it falls far enough from its recent high (owner, 2026-12-24: "just buy each time it dips to the
set percentage over the lookback period"), up to its level's most in one coin, and sells it all on a bounce or (when it
is on) a stop-loss, both measured from the average price paid. The stop-loss is off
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
    summary="Buys BTC every time it dips. Sells when it bounces back.",
    how_it_works=(
        "Waits in cash and watches BTC's recent high.",
        "Every time BTC falls far enough below it, it buys the same amount again, up to 70% of the money.",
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
        Setting("dropPct", "Fall to buy", "How far BTC must fall from its recent high, each time.", "%",
                (2, 3, 5, 8), 3, 1, 50),
        Setting("buySharePct", "Each buy",
                "Share of the money you put in. It stops at 70% in all; the rest stays cash.", "%",
                (5, 10, 25, 50), 10, 5, 100),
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


def state_holding(bought: Mapping[str, tuple[float, float, float]]) -> dict[str, Any]:
    """decide()'s state for money that already holds what `bought` says: coin -> its average buy price, the share of
    the money spent on it, and when it was last bought (unix seconds). For a customer who followed the model account
    and then changes a setting: the BTC they hold stays a position, and the next dips add to it, instead of a fresh
    start that sells it all."""
    if "BTC" not in bought:
        return _waiting(None)
    price, spent, t = bought["BTC"]
    return {"in_position": True, "entry_price": price, "spent": spent, "last_t": t}


def _waiting(last_t: float | None) -> dict[str, Any]:
    return {"in_position": False, "entry_price": None, "spent": 0.0, "last_t": last_t}


def decide(
    history: Mapping[str, Sequence[Bar]], settings: Mapping[str, Any], state: dict[str, Any], now: datetime
) -> Decision | None:
    """State: `entry_price`, the average price paid; `spent`, the share of the money spent (the money at the first
    buy is 1); `last_t`, the bar of the last buy or sell."""
    s = validate_settings(SPEC, settings)
    bars = history.get("BTC")
    if not bars:
        return None
    first = not state
    if first:
        state.update(_waiting(None))
    last = bars[-1]
    price = last.close
    most = apply_guardrails({"BTC": 1.0}, SPEC.level)["BTC"]
    entry = state["entry_price"]
    # A state from before it bought on every dip has no "spent": its one buy counts as all it may spend.
    spent = state.get("spent", most if state["in_position"] else 0.0)

    if state["in_position"]:
        change = (price / entry - 1) * 100
        reason = None
        if change >= s["takeProfitPct"]:
            reason = f"BTC rose {change:.1f}% above the average buy price of ${entry:,.0f}, so it took the profit"
        elif s["stopLossPct"] > 0 and change <= -s["stopLossPct"]:
            reason = f"BTC fell {-change:.1f}% below the average buy price of ${entry:,.0f}, so the stop-loss sold it"
        if reason is not None:
            state.clear()
            state.update(_waiting(last.t))
            return Decision({"BTC": 0.0}, reason)

    hours = s["lookbackHours"]
    start = now.timestamp() - hours * 3600
    # Only prices since the last buy or sell count, so every buy needs a fresh fall.
    since = state.get("last_t", state.get("exit_t"))
    # Newest first, so a short look-back never reads all 90 days.
    recent = takewhile(lambda b: b.t >= start and (since is None or b.t >= since), reversed(bars))
    high = max((b.close if b.t == since else b.high for b in recent), default=None)
    room = most - spent
    if high is not None and room > 0.0001:
        drop = (1 - price / high) * 100
        if drop >= s["dropPct"]:
            buy = min(s["buySharePct"] / 100, room)
            units = (spent / entry if spent else 0.0) + buy / price
            spent += buy
            state.clear()
            state.update(in_position=True, entry_price=spent / units, spent=spent, last_t=last.t)
            # BTC's share of what the money is worth now: trading to it spends exactly `buy`.
            held = units * price
            reason = (f"BTC fell {drop:.1f}% from its {hours}-hour high of ${high:,.0f}, "
                      f"so it bought BTC with {pct_text(buy)} of the money")
            return Decision(apply_guardrails({"BTC": held / (1 - spent + held)}, SPEC.level),
                            ("Starting position: " if first else "") + reason)
    if first:
        return Decision({"BTC": 0.0}, f"Starting position: all cash, waiting for BTC to fall {s['dropPct']}% "
                                      f"from its {hours}-hour high")
    return None
