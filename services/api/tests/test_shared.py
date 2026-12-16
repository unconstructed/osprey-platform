"""COINS is packages/shared's coins.json (the TS side reads the same file), and risk-levels.json follows spec
section 4."""

import json
from pathlib import Path

from osprey_api.risklevels import CASH, COIN_NAMES, COINS, TRADE_COINS, levels, lowest_fitting

SHARED = Path(__file__).resolve().parents[3] / "packages" / "shared"


def test_coins_are_the_shared_package_s() -> None:
    data = json.loads((SHARED / "coins.json").read_text())
    assert COINS == tuple(c["coin"] for c in data["coins"]) and CASH == data["cash"] == "USDC"
    assert COINS[:3] == ("BTC", "ETH", "USDC") and len(COINS) == 13 and CASH not in TRADE_COINS
    assert COIN_NAMES["BTC"] == "Bitcoin" and all(COIN_NAMES[c] for c in COINS)
    index = (SHARED / "src" / "index.ts").read_text()
    assert "import featured from '../coins.json';" in index and "featured.coins.map((c) => c.coin)" in index


def test_risk_levels() -> None:
    by_id = {lv["id"]: lv for lv in levels()}
    assert list(by_id) == ["cash-first", "steady", "balanced", "bold", "explorer"]
    steady = by_id["steady"]
    assert (steady["minCashPct"], steady["maxCoinPct"], steady["drawdownBudgetPct"]) == (20, 60, 35)
    # a mix's level (Your own mix): the least risky one whose coins and limits it fits
    mixes = ({"BTC": 0.1, "ETH": 0.1}, {"BTC": 0.24, "ETH": 0.16}, {"BTC": 0.64, "ETH": 0.16}, {"BTC": 0.5, "ETH": 0.5},
             {"BTC": 1.0}, {"SOL": 0.1})
    assert [lowest_fitting(m) for m in mixes] == ["cash-first", "steady", "balanced", "bold", None, "balanced"]
    assert by_id["bold"]["drawdownBudgetPct"] == 60 and "drawdownBudgetPct" not in by_id["bold"]["placeholderFields"]
    assert set(by_id["explorer"]["coins"]) == set(COINS)
    for lv in levels():
        assert lv["forWho"] and set(lv["coins"]) <= set(COINS)
        assert set(lv["placeholderFields"]) <= {"coins", "minCashPct", "maxCoinPct", "drawdownBudgetPct",
                                                "stopLossRequired"}
