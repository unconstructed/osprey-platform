"""Your own mix: BTC, ETH and cash in the shares the customer picks, rebalanced when a coin drifts out of its band.

Not a lab strategy, so the engine never runs it and it has no track record: the API decides it every 5 minutes. Its
risk level comes from the mix (the API's risklevels.strategy_level), not from the spec. Stays in the platform when
the lab's package replaces the placeholders.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Any

from .base import Bar, Decision, Setting, StrategySpec, validate_settings
from .steady_mix import rebalance

SPEC = StrategySpec(
    slug="own-mix",
    name="Your own mix",
    level="steady",  # the default mix's level; the real one comes from the settings
    summary="BTC, ETH and cash in the shares you choose, kept there as prices move. Your mix, not one of ours.",
    how_it_works=(
        "Splits the money into BTC, ETH and cash in the shares you choose.",
        "Watches the mix every 5 minutes as prices move.",
        "When a coin drifts too far from its share, it trades back to your mix.",
        "Its risk level comes from your mix: more crypto, or more in one coin, is a higher level.",
    ),
    risks=(
        "BTC and ETH can fall a lot, and the crypto part falls with them.",
        "Rebalancing sells some of a coin that is rising and buys some of one that is falling.",
        "It's your mix: the lab hasn't tested it and it has no track record.",
    ),
    coins=("BTC", "ETH"),
    settings=(
        Setting("cryptoSharePct", "Crypto share", "How much is in BTC and ETH. The rest stays in cash.", "%",
                (10, 20, 30, 40, 50, 60, 70, 80, 90, 100), 40),
        Setting("btcSplitPct", "BTC part of the crypto", "How much of the crypto share is BTC. The rest is ETH.", "%",
                (0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100), 60),
        Setting("bandPct", "Drift band",
                "How far a coin may drift from its share, as a percent of that share, before it rebalances.", "%",
                (10, 20, 30, 50), 30),
    ),
    history_hours=1,
    placeholder=False,
    own=True,
)


def targets_for(settings: Mapping[str, int]) -> dict[str, float]:
    """The shares the settings ask for, with 4 decimals. No level's limits are applied: the mix sets the level."""
    s = validate_settings(SPEC, settings)
    btc = s["cryptoSharePct"] * s["btcSplitPct"]  # in hundredths of a percent
    return {"BTC": btc / 10_000, "ETH": (s["cryptoSharePct"] * 100 - btc) / 10_000}


def decide(
    history: Mapping[str, Sequence[Bar]], settings: Mapping[str, Any], state: dict[str, Any], now: datetime
) -> Decision | None:
    s = validate_settings(SPEC, settings)
    return rebalance(SPEC.coins, targets_for(s), s["bandPct"], history, state)
