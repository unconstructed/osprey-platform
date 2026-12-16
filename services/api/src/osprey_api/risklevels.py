"""The featured coins (packages/shared/coins.json) and the five risk levels (packages/shared/risk-levels.json), ordered
by how much risk. Demo trades every coin Coinbase prices in dollars (prices.py learns that list at runtime); the
featured coins are what strategies and risk levels offer, and the fallback when Coinbase's list can't be read."""

import json
from collections.abc import Mapping
from functools import cache
from pathlib import Path
from typing import Any

from osprey_strategies import StrategySpec, own_mix

SHARED = Path(__file__).resolve().parents[4] / "packages" / "shared"
LEVELS_FILE = SHARED / "risk-levels.json"
_COINS_FILE = json.loads((SHARED / "coins.json").read_text())

# The featured coins, read from the same file as COINS in packages/shared/src/index.ts.
COINS: tuple[str, ...] = tuple(c["coin"] for c in _COINS_FILE["coins"])
COIN_NAMES: dict[str, str] = {c["coin"]: c["name"] for c in _COINS_FILE["coins"]}
CASH: str = _COINS_FILE["cash"]
TRADE_COINS = tuple(c for c in COINS if c != CASH)


@cache
def levels() -> list[dict[str, Any]]:
    """RiskLevel[] as served by GET /api/risk-levels (camelCase)."""
    data: list[dict[str, Any]] = json.loads(LEVELS_FILE.read_text())
    return data


def level_ids() -> list[str]:
    return [lv["id"] for lv in levels()]


def get_level(level_id: str) -> dict[str, Any]:
    for lv in levels():
        if lv["id"] == level_id:
            return lv
    raise KeyError(level_id)


def lowest_fitting(targets: Mapping[str, float]) -> str | None:
    """The least risky level whose coins, maxCoinPct and minCashPct fit these shares (cash is the rest), or None."""
    cash = 1 - sum(targets.values())
    for lv in levels():
        held = [s for c, s in targets.items() if s > 0 and c in lv["coins"]]
        if (len(held) == sum(1 for s in targets.values() if s > 0) and cash * 100 >= lv["minCashPct"] - 1e-6
                and all(s * 100 <= lv["maxCoinPct"] + 1e-6 for s in held)):
            return str(lv["id"])
    return None


def strategy_level(spec: StrategySpec, settings: Mapping[str, Any]) -> str | None:
    """A strategy's risk level. Your own mix's is the least risky level its mix fits (None: it fits none)."""
    return lowest_fitting(own_mix.targets_for(settings)) if spec.own else spec.level
