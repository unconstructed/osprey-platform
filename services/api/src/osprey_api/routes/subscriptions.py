"""Strategy subscriptions: list, subscribe, change, stop."""

from typing import Any, Literal

from fastapi import APIRouter
from pydantic import BaseModel, Field

from .. import topups
from ..auth import CurrentUser, Db
from ..clock import get_clock
from ..money import MAX_AMOUNT_USD, to_cents
from ..trading import subscriptions as subs

router = APIRouter()


class SubscribeBody(BaseModel):
    strategy: str
    allocationUsd: float = Field(gt=0, le=MAX_AMOUNT_USD)
    mode: Literal["auto", "approve"]
    settings: dict[str, Any] | None = None
    lossLimitPct: float | None = None
    feeBudgetPct: float | None = None
    name: str | None = Field(None, max_length=200)  # Your own mix only


class TopUpBody(BaseModel):
    usd: float = Field(gt=0, le=MAX_AMOUNT_USD)
    every: Literal["week", "month"]


class PatchBody(BaseModel):
    mode: Literal["auto", "approve"] | None = None
    settings: dict[str, Any] | None = None
    allocationUsd: float | None = Field(None, gt=0, le=MAX_AMOUNT_USD)
    lossLimitPct: float | None = None
    feeBudgetPct: float | None = None
    status: Literal["active", "paused"] | None = None
    autoTopUp: TopUpBody | None = None  # sent as null: off
    name: str | None = Field(None, max_length=200)  # Your own mix only; "" takes it off


@router.get("/subscriptions")
def list_subs(db: Db, user: CurrentUser) -> list[dict[str, Any]]:
    out = [subs.sub_json(db, s) for s in subs.list_subscriptions(db, user, get_clock().now())]
    db.commit()
    return out


@router.post("/subscriptions")
def subscribe(body: SubscribeBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    sub = subs.create(db, user, get_clock().now(), strategy=body.strategy,
                      allocation_cents=to_cents(body.allocationUsd), mode=body.mode,
                      settings=body.settings, loss_limit_pct=body.lossLimitPct, fee_budget_pct=body.feeBudgetPct,
                      name=body.name)
    return subs.sub_json(db, sub)


@router.patch("/subscriptions/{sub_id}")
def change(sub_id: str, body: PatchBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    sub = subs.get_own(db, user, sub_id)
    subs.update(db, user, sub, get_clock().now(), mode=body.mode, settings=body.settings,
                allocation_cents=None if body.allocationUsd is None else to_cents(body.allocationUsd),
                loss_limit_pct=body.lossLimitPct, fee_budget_pct=body.feeBudgetPct, status=body.status,
                name=body.name)
    if "autoTopUp" in body.model_fields_set:
        topups.save(db, sub, body.autoTopUp.model_dump() if body.autoTopUp else None, get_clock().now())
    return subs.sub_json(db, sub)


@router.delete("/subscriptions/{sub_id}")
def stop(sub_id: str, db: Db, user: CurrentUser) -> dict[str, bool]:
    subs.stop(db, user, subs.get_own(db, user, sub_id), get_clock().now())
    return {"ok": True}
