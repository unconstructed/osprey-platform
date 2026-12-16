"""Recurring stock buys: list, set up, change (or pause), delete, and Approve or Skip a run that waits for your OK.
Weekday: 0 = Monday ... 4 = Friday."""

from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel, Field

from .. import stockrecurring
from ..auth import CurrentUser, Db
from ..clock import get_clock
from ..errors import bad_request
from ..money import to_cents

router = APIRouter()


class Body(BaseModel):
    symbol: str = Field(max_length=12)
    usd: float = Field(gt=0)
    every: str
    weekday: int | None = None
    mode: str = "approve"
    realMoney: bool = False  # the app showed REAL MONEY for it (realmoney.check_choice)


class Patch(BaseModel):
    symbol: str | None = Field(None, max_length=12)
    usd: float | None = Field(None, gt=0)
    every: str | None = None
    weekday: int | None = None
    mode: str | None = None
    status: str | None = None


@router.get("/stocks/recurring")
def list_recurring(db: Db, user: CurrentUser) -> list[dict[str, Any]]:
    return [stockrecurring.to_json(db, rb) for rb in stockrecurring.list_for(db, user)]


@router.post("/stocks/recurring")
def create(body: Body, db: Db, user: CurrentUser) -> dict[str, Any]:
    rb = stockrecurring.create(db, user, get_clock().now(), symbol=body.symbol, cents=to_cents(body.usd),
                               every=body.every, weekday=body.weekday, mode=body.mode, real_money=body.realMoney)
    return stockrecurring.to_json(db, rb)


@router.patch("/stocks/recurring/{rb_id}")
def change(rb_id: str, body: Patch, db: Db, user: CurrentUser) -> dict[str, Any]:
    changes = {("cents" if k == "usd" else k): getattr(body, k) for k in body.model_fields_set}
    if "cents" in changes:
        if changes["cents"] is None:
            raise bad_request("missing_amount", "Pick an amount for this recurring buy.")
        changes["cents"] = to_cents(changes["cents"])
    rb = stockrecurring.update(db, user, stockrecurring.get_own(db, user, rb_id), get_clock().now(), changes)
    return stockrecurring.to_json(db, rb)


@router.delete("/stocks/recurring/{rb_id}")
def delete(rb_id: str, db: Db, user: CurrentUser) -> dict[str, bool]:
    stockrecurring.delete(db, user, stockrecurring.get_own(db, user, rb_id), get_clock().now())
    return {"ok": True}


@router.post("/stocks/recurring/{rb_id}/approve")
def approve(rb_id: str, db: Db, user: CurrentUser) -> dict[str, Any]:
    rb = stockrecurring.get_own(db, user, rb_id)
    sent = stockrecurring.approve(db, user, rb, get_clock().now())
    return {**sent, "recurring": stockrecurring.to_json(db, rb)}


@router.post("/stocks/recurring/{rb_id}/skip")
def skip(rb_id: str, db: Db, user: CurrentUser) -> dict[str, Any]:
    rb = stockrecurring.get_own(db, user, rb_id)
    stockrecurring.skip(db, rb, get_clock().now())
    return stockrecurring.to_json(db, rb)
