"""The five strategies (one per risk level; stand-ins for the alpha) and Your own mix, by slug."""

from __future__ import annotations

from typing import NamedTuple

from . import dip_buy_btc, momentum_bold, own_mix, steady_mix
from .base import DecideFn, StrategySpec


class StrategyEntry(NamedTuple):
    spec: StrategySpec
    decide: DecideFn


ALL: tuple[StrategyEntry, ...] = (
    StrategyEntry(steady_mix.CASH_FIRST, steady_mix.decide_cash_first),
    StrategyEntry(steady_mix.SPEC, steady_mix.decide),
    StrategyEntry(dip_buy_btc.SPEC, dip_buy_btc.decide),
    StrategyEntry(momentum_bold.SPEC, momentum_bold.decide),
    StrategyEntry(momentum_bold.EXPLORER, momentum_bold.decide_explorer),
    StrategyEntry(own_mix.SPEC, own_mix.decide),
)

_BY_SLUG = {e.spec.slug: e for e in ALL}


def by_slug(slug: str) -> StrategyEntry:
    """The strategy with this slug. Raises KeyError for an unknown slug."""
    return _BY_SLUG[slug]
