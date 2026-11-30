"""Coins and the five risk levels (packages/shared/risk-levels.json), ordered by how much risk."""

import json
from functools import cache
from pathlib import Path
from typing import Any

# Same as COINS in packages/shared/src/index.ts (a test keeps them equal).
COINS = ("BTC", "ETH", "USDC", "SOL", "XRP", "DOGE", "ADA", "LINK", "AVAX", "LTC", "AAVE", "UNI", "AERO")
CASH = "USDC"
TRADE_COINS = tuple(c for c in COINS if c != CASH)

LEVELS_FILE = Path(__file__).resolve().parents[4] / "packages" / "shared" / "risk-levels.json"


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


def rank(level_id: str) -> int:
    """0 = least risk (cash-first) ... 4 = most (explorer)."""
    return level_ids().index(level_id)


def level_coins(level_id: str) -> list[str]:
    coins: list[str] = get_level(level_id)["coins"]
    return coins
