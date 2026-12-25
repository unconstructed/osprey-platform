"""Stock rules (stockrules.py; docs/stocks-plan.md section 7): the five templates, your rules (make, pause, switch mode
or move money, delete) and their Test it first (stocktests.request_rule). Mounted before routes/stocks.py; no path
here can be taken for a stock symbol (symbols are upper case)."""

from typing import Any, Literal

from fastapi import APIRouter
from osprey_strategies import stock_rules
from pydantic import BaseModel, Field

from .. import stockmix, stockrules, stocktests, topups
from ..auth import CurrentUser, Db
from ..broker import BrokerError
from ..clock import get_clock
from ..errors import ApiError
from ..money import MAX_AMOUNT_USD, to_cents
from .subscriptions import TopUpBody

router = APIRouter()
Mode = Literal["approve", "auto"]


def _unavailable(e: BrokerError) -> ApiError:
    return ApiError(503, "broker_unavailable", e.message)


@router.get("/stocks/rules/templates")
def templates() -> list[dict[str, Any]]:
    """The five stock rule templates (RuleTemplate). Every range is a placeholder."""
    return stock_rules.templates_json()


@router.get("/stocks/rules")
def rules(db: Db, user: CurrentUser) -> dict[str, Any]:
    """Your stock rules: active and paused ones (newest first), then the last 10 stopped."""
    now = get_clock().now()
    w = stockmix.window(now)
    try:
        out = [stockrules.rule_json(db, r, now, w) for r in stockrules.list_rules(db, user.key)]
    except BrokerError as e:
        raise _unavailable(e) from None
    db.commit()  # the user row, on a first call
    return {"rules": out}


class RuleSettings(BaseModel):
    """StockRuleSettings: checked by stock_rules.validate, which words every refusal for the customer."""

    template: str = Field(max_length=40)
    symbols: list[str] = Field(max_length=20)
    params: dict[str, Any] = Field(default_factory=dict)
    allocationUsd: float | None = None  # rules that buy: their money; Take profit and Trailing stop: none (or 0)

    def settings(self) -> dict[str, Any]:
        return self.model_dump()


class StartBody(RuleSettings):
    name: str | None = Field(default=None, max_length=200)
    mode: Mode = "approve"
    testId: str | None = Field(default=None, max_length=36)  # a finished Test it first of these settings
    realMoney: bool = False  # the app showed REAL MONEY for it (realmoney.check_choice)


@router.post("/stocks/rules")
def start(body: StartBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    now = get_clock().now()
    settings = body.model_dump(include={"template", "symbols", "params", "allocationUsd"})
    try:
        run = stockrules.start(db, user, now, settings=settings, name=body.name, mode=body.mode, test_id=body.testId,
                               real_money=body.realMoney)
        return stockrules.rule_json(db, run, now)
    except BrokerError as e:
        raise _unavailable(e) from None


class UpdateBody(BaseModel):
    paused: bool | None = None
    mode: Mode | None = None
    allocationUsd: float | None = Field(None, gt=0, le=MAX_AMOUNT_USD)
    autoTopUp: TopUpBody | None = None  # sent as null: off


@router.patch("/stocks/rules/{rule_id}")
def update(rule_id: str, body: UpdateBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    """Pause (a trade waiting for your OK is skipped) or resume, switch mode, or change its money or auto top-up.
    Settings never change: delete the rule and make a new one."""
    now = get_clock().now()
    run = stockrules.get_rule(db, user.key, rule_id)
    try:
        stockrules.update(db, user, run, now, paused=body.paused, mode=body.mode,
                          allocation_cents=None if body.allocationUsd is None else to_cents(body.allocationUsd))
        if "autoTopUp" in body.model_fields_set:
            topups.save(db, run, body.autoTopUp.model_dump() if body.autoTopUp else None, now)
        return stockrules.rule_json(db, run, now)
    except BrokerError as e:
        raise _unavailable(e) from None


@router.delete("/stocks/rules/{rule_id}")
def stop(rule_id: str, db: Db, user: CurrentUser) -> dict[str, Any]:
    """Deletes the rule: it stops for good. Nothing is sold."""
    now = get_clock().now()
    run = stockrules.get_rule(db, user.key, rule_id)
    stockrules.stop(db, user, run, now)
    try:
        return stockrules.rule_json(db, run, now)
    except BrokerError as e:
        raise _unavailable(e) from None


class TestBody(BaseModel):
    rule: RuleSettings


@router.post("/stocks/rules/tests")
def request_test(body: TestBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    """Test it first: the rule's settings and money on real past prices, run by the engine in about a minute. The
    same settings asked again within a day give the same test back; one test (a mix's or a rule's) runs at a time."""
    try:
        t = stocktests.request_rule(db, user.key, body.rule.settings(), get_clock().now())
    except BrokerError as e:
        raise _unavailable(e) from None
    return stocktests.rule_test_json(t)


@router.get("/stocks/rules/tests/{test_id}")
def get_test(test_id: str, db: Db, user: CurrentUser) -> dict[str, Any]:
    return stocktests.rule_test_json(stocktests.get(db, user.key, test_id, get_clock().now(), rule=True))
