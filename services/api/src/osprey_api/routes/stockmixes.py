"""Stock mixes (stockmix.py; docs/stocks-plan.md section 5): the five Osprey mixes, the customer's runs of them and
of Your own stock mix, the rebalances waiting for an OK, and Test it first (stocktests.py). Mounted before
routes/stocks.py; no path here can be taken for a stock symbol (symbols are upper case)."""

from typing import Any, Literal

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field

from .. import stockmix, stocktests, topups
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


@router.get("/stocks/mixes")
def mixes() -> dict[str, Any]:
    """The five Osprey stock mixes, in level order. The same for everyone, and shown even with stocks off."""
    return {"mixes": stockmix.catalog_json(get_clock().now())}


@router.get("/stocks/subscriptions")
def subscriptions(db: Db, user: CurrentUser) -> dict[str, Any]:
    """Your stock mixes: running and paused ones (newest first), then the last 10 stopped."""
    now = get_clock().now()
    w = stockmix.window(now)
    try:
        out = [stockmix.run_json(db, r, now, w) for r in stockmix.list_runs(db, user.key)]
    except BrokerError as e:
        raise _unavailable(e) from None
    db.commit()  # the user row, on a first call
    return {"subscriptions": out}


class StartBody(BaseModel):
    mix: str = Field(min_length=1, max_length=40)  # an Osprey mix's slug, or "own-stocks"
    allocationUsd: float = Field(gt=0, le=MAX_AMOUNT_USD)
    mode: Mode = "approve"
    settings: dict[str, Any] | None = None  # Your own stock mix only (StockMixSettings)
    testId: str | None = Field(default=None, max_length=36)  # Your own stock mix: its Test it first
    lossLimitPct: float | None = None
    realMoney: bool = False  # the app showed REAL MONEY for it (realmoney.check_choice)
    name: str | None = Field(None, max_length=200)  # Your own stock mix only


@router.post("/stocks/subscriptions")
def start(body: StartBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    now = get_clock().now()
    try:
        run = stockmix.start(db, user, now, mix=body.mix, allocation_cents=to_cents(body.allocationUsd),
                             mode=body.mode, settings=body.settings, test_id=body.testId,
                             loss_limit_pct=body.lossLimitPct, real_money=body.realMoney, name=body.name)
        return stockmix.run_json(db, run, now)
    except BrokerError as e:
        raise _unavailable(e) from None


class UpdateBody(BaseModel):
    paused: bool | None = None
    mode: Mode | None = None
    lossLimitPct: float | None = None
    allocationUsd: float | None = Field(None, gt=0, le=MAX_AMOUNT_USD)
    autoTopUp: TopUpBody | None = None  # sent as null: off
    name: str | None = Field(None, max_length=200)  # Your own stock mix only; "" takes it off


@router.patch("/stocks/subscriptions/{run_id}")
def update(run_id: str, body: UpdateBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    now = get_clock().now()
    run = stockmix.get_run(db, user.key, run_id)
    try:
        stockmix.update(db, user, run, now, paused=body.paused, mode=body.mode, loss_limit_pct=body.lossLimitPct,
                        allocation_cents=None if body.allocationUsd is None else to_cents(body.allocationUsd),
                        rename=body.name)
        if "autoTopUp" in body.model_fields_set:
            topups.save(db, run, body.autoTopUp.model_dump() if body.autoTopUp else None, now)
        return stockmix.run_json(db, run, now)
    except BrokerError as e:
        raise _unavailable(e) from None


@router.delete("/stocks/subscriptions/{run_id}")
def stop(run_id: str, db: Db, user: CurrentUser) -> dict[str, Any]:
    """Stops the mix. Nothing is sold."""
    now = get_clock().now()
    run = stockmix.get_run(db, user.key, run_id)
    stockmix.stop(db, user, run, now)
    try:
        return stockmix.run_json(db, run, now)
    except BrokerError as e:
        raise _unavailable(e) from None


@router.get("/stocks/rebalances")
def rebalances(db: Db, user: CurrentUser, status: Literal["waiting", "placing", "done", "skipped", "expired",
                                                          "failed"] | None = Query(None)) -> dict[str, Any]:
    """Your stock mixes' rebalances, newest first (at most 50); ?status=waiting for the ones waiting for your OK."""
    out = [stockmix.rebalance_json(db, rb) for rb in stockmix.list_rebalances(db, user.key, status)]
    db.commit()
    return {"rebalances": out}


@router.post("/stocks/rebalances/{rb_id}/approve")
def approve(rb_id: str, db: Db, user: CurrentUser) -> dict[str, Any]:
    """Sends the rebalance's sells now; its buys follow when they are final."""
    try:
        rb = stockmix.approve(db, user, rb_id, get_clock().now())
    except BrokerError as e:
        raise _unavailable(e) from None
    return stockmix.rebalance_json(db, rb)


@router.post("/stocks/rebalances/{rb_id}/skip")
def skip(rb_id: str, db: Db, user: CurrentUser) -> dict[str, Any]:
    return stockmix.rebalance_json(db, stockmix.skip(db, user, rb_id, get_clock().now()))


class TestBody(BaseModel):
    settings: dict[str, Any]  # StockMixSettings


@router.post("/stocks/tests")
def request_test(body: TestBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    """Test it first: Your own stock mix's settings on real past prices, run by the engine in about a minute. The
    same settings asked again within a day give the same test back."""
    try:
        return stocktests.test_json(stocktests.request(db, user.key, body.settings, get_clock().now()))
    except BrokerError as e:
        raise _unavailable(e) from None


@router.get("/stocks/tests/{test_id}")
def get_test(test_id: str, db: Db, user: CurrentUser) -> dict[str, Any]:
    return stocktests.test_json(stocktests.get(db, user.key, test_id, get_clock().now()))
