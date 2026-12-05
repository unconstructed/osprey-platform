"""The Python copy of COINS matches packages/shared, and risk-levels.json follows spec section 4."""

import re
from pathlib import Path

from osprey_api.risklevels import COINS, levels, lowest_fitting

INDEX = Path(__file__).resolve().parents[3] / "packages" / "shared" / "src" / "index.ts"


def test_coins_match_the_shared_package() -> None:
    m = re.search(r"export const COINS = \[(.*?)\] as const", INDEX.read_text())
    assert m is not None
    assert tuple(re.findall(r"'(\w+)'", m.group(1))) == COINS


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
