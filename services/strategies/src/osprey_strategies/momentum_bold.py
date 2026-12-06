"""Holds the strongest few coins of the lookback, rotates on a schedule. Bold momentum and, over every coin, Explorer
momentum. Stand-ins for the alpha, not lab-approved strategies."""

from __future__ import annotations

from bisect import bisect_right
from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Any

from .base import Bar, DecideFn, Decision, Setting, StrategySpec, apply_guardrails, validate_settings

HOW = (
    "Ranks the coins by how much their price changed over the last hours.",
    "Holds the strongest few in equal parts. A coin that fell is not bought; its part stays in cash.",
    "Ranks again on a schedule and switches to the new strongest coins.",
    "A coin it holds stays until it drops two places below the cut (out of the top 5 when it holds 3), so a small "
    "change in rank doesn't cost a sell and a buy back.",
)

# A held coin stays until it falls this many places below the cut: fewer switches, fewer fees (owner, 2026-12-06).
BUFFER = 2


def _settings(coins: int, top_k: int) -> tuple[Setting, ...]:
    return (
        Setting("topK", "Coins to hold", "How many of the strongest coins to hold, in equal parts.", "coins",
                (2, 3, 4), top_k, 1, coins),
        Setting("lookbackHours", "Measure over", "How many hours of price change to rank the coins by.", "hours",
                (24, 72, 168), 72, 1, 168),
        Setting("rotateHours", "Switch every",
                "How often to rank the coins again and switch. At least every 6 hours: each switch pays fees on "
                "what it sells and buys.", "hours",
                (6, 24, 168), 24, 6, 720),
    )


SPEC = StrategySpec(
    slug="momentum-bold",
    name="Bold momentum",
    level="bold",
    summary="Holds the few big coins that rose the most lately, and switches to the new leaders on a schedule.",
    how_it_works=HOW,
    risks=(
        "Coins that rose fast can turn and fall fast.",
        "Smaller coins swing more than BTC and ETH, and the whole mix can fall together.",
        "Every switch pays fees on what it sells and buys, so switching often costs more.",
    ),
    coins=("BTC", "ETH", "SOL", "LINK", "AAVE", "UNI", "AERO", "AVAX"),
    settings=_settings(8, 3),
    history_hours=169,  # the longest lookback plus a bar before its start
)

EXPLORER = StrategySpec(
    slug="momentum-explorer",
    name="Explorer momentum",
    level="explorer",
    summary="Holds the coins that rose the most lately out of every coin we offer, and switches on a schedule.",
    how_it_works=HOW,
    risks=(
        "It can hold the smallest, wildest coins we offer, and they can fall very fast.",
        "Coins that rose fast can turn and fall fast, and the whole mix can fall together.",
        "Every switch pays fees on what it sells and buys, so switching often costs more.",
    ),
    coins=("BTC", "ETH", "SOL", "XRP", "DOGE", "ADA", "LINK", "AVAX", "LTC", "AAVE", "UNI", "AERO"),
    settings=_settings(12, 4),
    history_hours=169,
)


def _returns(coins: Sequence[str], history: Mapping[str, Sequence[Bar]], start: float) -> dict[str, float]:
    """Percent change from the last close at or before `start` to the latest close, per coin with enough history."""
    out: dict[str, float] = {}
    for coin in coins:
        bars = history.get(coin) or ()
        i = bisect_right(bars, start, key=lambda b: b.t)
        if i and bars[i - 1].close > 0:
            out[coin] = (bars[-1].close / bars[i - 1].close - 1) * 100
    return out


def decider(spec: StrategySpec) -> DecideFn:
    def decide(
        history: Mapping[str, Sequence[Bar]], settings: Mapping[str, Any], state: dict[str, Any], now: datetime
    ) -> Decision | None:
        s = validate_settings(spec, settings)
        ts = now.timestamp()
        first = not state
        due = first or state["settings"] != s or ts >= state["last_rotation"] + s["rotateHours"] * 3600
        if not due:
            return None
        hours, k = s["lookbackHours"], s["topK"]
        returns = _returns(spec.coins, history, ts - hours * 3600)
        if not returns:
            return None  # not enough history yet; state untouched
        ranked = sorted(returns, key=lambda c: (-returns[c], spec.coins.index(c)))
        previous = state.get("targets") or {}
        # A coin it holds stays while it still rose and ranks within BUFFER places of the cut; a new one needs top k.
        keep = [c for c in ranked[:k + BUFFER] if previous.get(c, 0) > 0 and returns[c] > 0][:k]
        new = [c for c in ranked[:k] if c not in keep and returns[c] > 0]
        picks = sorted(keep + new[:k - len(keep)], key=ranked.index)
        targets = apply_guardrails({c: (1 / k if c in picks else 0.0) for c in spec.coins}, spec.level)
        state.update(last_rotation=ts, settings=s, targets=targets)
        if not first and previous == targets:
            return None

        moves = ", ".join(f"{c} {returns[c]:+.1f}%" for c in picks)
        if not picks:
            body = f"no coin rose over the last {hours} hours, so it holds cash"
        elif len(picks) == k and set(picks) <= set(ranked[:k]):
            body = f"the {k} strongest coins over {hours} hours: {moves}"
        elif len(picks) == k:
            body = f"{moves} over {hours} hours (a coin it holds stays until it drops out of the top {k + BUFFER})"
        else:
            which = "only coin" if len(picks) == 1 else f"{len(picks)} coins"
            body = f"the {which} that rose over {hours} hours: {moves}; the rest is in cash"
        if first:
            reason = f"Starting position: {body}"
        elif picks:
            reason = f"Switched to {body}"
        else:
            reason = body[0].upper() + body[1:]
        return Decision(targets, reason)

    return decide


decide = decider(SPEC)
decide_explorer = decider(EXPLORER)
