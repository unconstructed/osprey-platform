"""The Python copy of COINS matches packages/shared, and risk-levels.json follows spec section 4."""

import re
from pathlib import Path

from osprey_api.risklevels import COINS, levels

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
    assert steady["holdMixMaxRebalancesPer30d"] == 2 and steady["holdMixCapChoices"] == [1, 2, 4, 8, None]
    assert by_id["bold"]["drawdownBudgetPct"] == 60 and "drawdownBudgetPct" not in by_id["bold"]["placeholderFields"]
    assert set(by_id["explorer"]["coins"]) == set(COINS)
    for lv in levels():
        assert lv["forWho"] and set(lv["coins"]) <= set(COINS)
        assert set(lv["placeholderFields"]) <= {"coins", "minCashPct", "maxCoinPct", "drawdownBudgetPct",
                                                "stopLossRequired"}
