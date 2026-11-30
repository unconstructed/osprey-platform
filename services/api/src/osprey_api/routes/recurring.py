"""Recurring buys: list, set up, change (or pause), delete. Weekday: 0 = Monday ... 6 = Sunday."""

from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel, Field

from ..auth import CurrentUser, Db
from ..clock import get_clock
from ..errors import bad_request
from ..freepool import recurring
from ..money import to_cents

router = APIRouter()


class RecurringBody(BaseModel):
    coin: str
    usd: float = Field(gt=0)
    every: str
    weekday: int | None = None
    hourUtc: int | None = None
    mode: str = "approve"


class RecurringPatch(BaseModel):
    coin: str | None = None
    usd: float | None = Field(None, gt=0)
    every: str | None = None
    weekday: int | None = None
    hourUtc: int | None = None
    mode: str | None = None
    status: str | None = None


@router.get("/recurring")
def list_recurring(db: Db, user: CurrentUser) -> list[dict[str, Any]]:
    return [recurring.to_json(rb) for rb in recurring.list_for(db, user, get_clock().now())]


@router.post("/recurring")
def create(body: RecurringBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    rb = recurring.create(db, user, get_clock().now(), coin=body.coin, cents=to_cents(body.usd), every=body.every,
                          weekday=body.weekday, hour_utc=body.hourUtc, mode=body.mode)
    return recurring.to_json(rb)


@router.patch("/recurring/{rb_id}")
def change(rb_id: str, body: RecurringPatch, db: Db, user: CurrentUser) -> dict[str, Any]:
    names = {"usd": "cents", "hourUtc": "hour_utc"}
    changes = {names.get(k, k): getattr(body, k) for k in body.model_fields_set}
    if "cents" in changes:
        if changes["cents"] is None:
            raise bad_request("missing_amount", "Pick an amount for this recurring buy.")
        changes["cents"] = to_cents(changes["cents"])
    rb = recurring.update(db, user, recurring.get_own(db, user, rb_id), get_clock().now(), changes)
    return recurring.to_json(rb)


@router.delete("/recurring/{rb_id}")
def delete(rb_id: str, db: Db, user: CurrentUser) -> dict[str, bool]:
    recurring.delete(db, user, recurring.get_own(db, user, rb_id), get_clock().now())
    return {"ok": True}
