"""Your own mix: any coins we trade and cash, in the shares the customer picks, rebalanced when a coin drifts out of
its band.

Not a lab strategy, so it has no model account and no track record: its own engine decides each customer's mix. Its
risk level comes from the mix (the API's risklevels.strategy_level), not from the spec. Stays in the platform when
the lab's package replaces the placeholders.

One setting per coin (`btcPct`, `ethPct`, ...): its whole-percent share of the money; 0 leaves it out. Mixes saved
before any coins (2026-12-06) had a crypto share split between BTC and ETH: upgrade() turns them into shares.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Any

from .base import Bar, Decision, Setting, StrategySpec, validate_settings
from .steady_mix import BAND, rebalance

# Every coin we trade (the API's TRADE_COINS; a test keeps them in step).
COINS = ("BTC", "ETH", "SOL", "XRP", "DOGE", "ADA", "LINK", "AVAX", "LTC", "AAVE", "UNI", "AERO")
DEFAULT_PCT = {"BTC": 25, "ETH": 15}  # the mix the builder starts on: 40% crypto, mostly BTC


def key(coin: str) -> str:
    """The setting for a coin's share: "btcPct"."""
    return f"{coin.lower()}Pct"


SPEC = StrategySpec(
    slug="own-mix",
    name="Your own mix",
    level="steady",  # the default mix's level; the real one comes from the settings
    summary="Any coins we trade and cash, in the shares you choose, kept there as prices move. Your mix, not one of "
            "ours.",
    how_it_works=(
        "Splits the money into the coins you pick and cash, in the shares you choose.",
        "Watches the mix every 5 minutes as prices move.",
        "When a coin drifts too far from its share, it trades back to your mix.",
        "Its risk level comes from your mix: more crypto, more in one coin, or smaller coins is a higher level.",
    ),
    risks=(
        "Coins can fall a lot, and the crypto part falls with them. Smaller coins swing the most.",
        "Rebalancing sells some of a coin that is rising and buys some of one that is falling.",
        "It's your mix, not one of ours, so it has no track record.",
    ),
    coins=COINS,
    settings=(
        *(Setting(key(c), f"{c} share", f"How much of the money is in {c}. 0 leaves it out.", "%",
                  (5, 10, 15, 20, 25, 30, 40, 50), DEFAULT_PCT.get(c, 0), 0, 100) for c in COINS),
        BAND,
    ),
    history_hours=1,
    placeholder=False,
    own=True,
)


def upgrade(settings: Mapping[str, Any]) -> dict[str, Any]:
    """Settings in today's form. A mix saved before any coins had `cryptoSharePct` split by `btcSplitPct`: BTC gets
    its part rounded to a whole percent and ETH the rest, so the crypto share is kept."""
    if "cryptoSharePct" not in settings:
        return dict(settings)
    crypto = int(settings["cryptoSharePct"])
    btc = round(crypto * int(settings.get("btcSplitPct", 60)) / 100)
    rest = {k: v for k, v in settings.items() if k not in ("cryptoSharePct", "btcSplitPct")}
    return {key("BTC"): btc, key("ETH"): crypto - btc} | rest


def targets_for(settings: Mapping[str, Any]) -> dict[str, float]:
    """The shares the settings ask for (0 to 1): each coin above 0. No level's limits are applied: the mix sets the
    level. Raises ValueError with a message for the customer: no coin, or more than 100% in all."""
    s = validate_settings(SPEC, settings)
    total = sum(s[key(c)] for c in COINS)
    if total == 0:
        raise ValueError("Pick at least one coin for your mix.")
    if total > 100:
        raise ValueError(f"Your coins add up to {total}%. Keep them at 100% or less: the rest is cash.")
    return {c: s[key(c)] / 100 for c in COINS if s[key(c)] > 0}


def decide(
    history: Mapping[str, Sequence[Bar]], settings: Mapping[str, Any], state: dict[str, Any], now: datetime
) -> Decision | None:
    s = validate_settings(SPEC, settings)
    targets = targets_for(s)
    if state:  # a mix from before any coins kept ETH at 0 when it was all BTC: the same mix, so no trade for it
        state["targets"] = {c: t for c, t in state["targets"].items() if t > 0}
    d = rebalance(tuple(targets), targets, s["bandPct"], history, state)
    # Every other coin at 0, so a coin taken out of the mix is sold.
    return None if d is None else Decision({c: targets.get(c, 0.0) for c in COINS}, d.reason)
