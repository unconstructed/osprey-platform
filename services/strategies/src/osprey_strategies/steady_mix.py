"""BTC, ETH and cash at a set mix, rebalanced when a coin drifts out of its band. Steady mix and, with a smaller
crypto share, Cash-first mix. Stand-ins for the alpha, not the lab's approved strategies."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Any

from .base import (
    Bar,
    DecideFn,
    Decision,
    Setting,
    StrategySpec,
    apply_guardrails,
    mix_text,
    pct_text,
    validate_settings,
)

HOW = (
    "Splits the money into BTC, ETH and cash in the shares you choose.",
    "Watches the mix every 5 minutes as prices move.",
    "When a coin drifts too far from its share, it trades back to the set mix.",
)
BAND = Setting("bandPct", "Drift band",
               "How far a coin may drift from its share, as a percent of that share, before it rebalances.", "%",
               (10, 20, 30, 50), 30, 5, 100)
BTC_SPLIT_HELP = "How much of the crypto share is BTC. The rest is ETH."

SPEC = StrategySpec(
    slug="steady-mix",
    name="Steady mix",
    level="steady",
    summary="Keeps BTC, ETH and cash at a set mix, and trades back to it when prices pull it away.",
    how_it_works=HOW,
    risks=(
        "BTC and ETH can fall a lot, and the crypto part falls with them.",
        "Rebalancing sells some of a coin that is rising and buys some of one that is falling.",
        "Every rebalance pays a fee, so a narrow drift band costs more.",
    ),
    coins=("BTC", "ETH"),
    settings=(
        Setting("cryptoSharePct", "Crypto share",
                "How much is in BTC and ETH. The rest stays in cash (at least 20% at the Steady level).", "%",
                (20, 30, 40, 50, 60), 40, 5, 80),
        Setting("btcSplitPct", "BTC part of the crypto", BTC_SPLIT_HELP, "%", (50, 60, 70, 80), 60, 0, 100),
        BAND,
    ),
    history_hours=1,
)

CASH_FIRST = StrategySpec(
    slug="cash-first-mix",
    name="Cash-first mix",
    level="cash-first",
    summary="Mostly cash, with a small part in BTC and ETH, and trades back to that mix when prices pull it away.",
    how_it_works=HOW,
    risks=(
        "The small crypto part can still fall a lot. Most of the money sits in cash and doesn't.",
        "With most of it in cash, it also gains little when BTC and ETH rise.",
        "Every rebalance pays a fee, so a narrow drift band costs more.",
    ),
    coins=("BTC", "ETH"),
    settings=(
        Setting("cryptoSharePct", "Crypto share",
                "How much is in BTC and ETH. The rest stays in cash (at least 70% at the Cash-first level).", "%",
                (10, 20, 30), 20, 5, 30),
        Setting("btcSplitPct", "BTC part of the crypto", BTC_SPLIT_HELP, "%", (40, 50, 60), 50, 0, 100),
        BAND,
    ),
    history_hours=1,
)


def targets_for(settings: Mapping[str, int], level: str = SPEC.level) -> dict[str, float]:
    crypto = settings["cryptoSharePct"] / 100
    btc = crypto * settings["btcSplitPct"] / 100
    return apply_guardrails({"BTC": btc, "ETH": crypto - btc}, level)


def _drifted(weights: Mapping[str, float], then: Mapping[str, float], now: Mapping[str, float]) -> dict[str, float]:
    """Shares now, given the shares and prices at the last rebalance."""
    values = {c: w * now[c] / then[c] for c, w in weights.items()}
    total = 1 - sum(weights.values()) + sum(values.values())
    return {c: v / total for c, v in values.items()}


def rebalance(
    coins: Sequence[str], targets: dict[str, float], band_pct: int, history: Mapping[str, Sequence[Bar]],
    state: dict[str, Any],
) -> Decision | None:
    """Trade to `targets` at the start, when they change, or when a coin drifts more than `band_pct` percent of its
    share away from it. Shared with Your own mix."""
    prices: dict[str, float] = {}
    for coin in coins:
        bars = history.get(coin)
        if not bars:
            return None
        prices[coin] = bars[-1].close
    if not state:
        reason = f"Starting position: {mix_text(targets)}"
    elif state["targets"] != targets:
        reason = f"Your settings changed, so it moved to {mix_text(targets)}"
    else:
        shares = _drifted(state["targets"], state["prices"], prices)
        band = band_pct / 100
        out = [c for c in coins if targets[c] > 0 and abs(shares[c] - targets[c]) > band * targets[c]]
        if not out:
            return None
        c = max(out, key=lambda c: abs(shares[c] - targets[c]) / targets[c])
        reason = (f"{c} drifted to {pct_text(shares[c])} of the mix (target {pct_text(targets[c])}), "
                  f"so it rebalanced to {mix_text(targets)}")
    state.clear()
    state.update(targets=targets, prices=prices)
    return Decision(dict(targets), reason)


def decider(spec: StrategySpec) -> DecideFn:
    def decide(
        history: Mapping[str, Sequence[Bar]], settings: Mapping[str, Any], state: dict[str, Any], now: datetime
    ) -> Decision | None:
        s = validate_settings(spec, settings)
        return rebalance(spec.coins, targets_for(s, spec.level), s["bandPct"], history, state)

    return decide


decide = decider(SPEC)
decide_cash_first = decider(CASH_FIRST)
