"""The pretend auto-trading permission: view, grant (a confirm on web, Face ID on the phone later), revoke."""

from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel, Field

from ..auth import CurrentUser, Db
from ..clock import get_clock
from ..money import MAX_AMOUNT_USD, to_cents
from ..trading import catchup, controls, permission

router = APIRouter()


class GrantBody(BaseModel):
    maxPerTradeUsd: float | None = Field(default=None, ge=1, le=MAX_AMOUNT_USD)
    maxPerDayUsd: float | None = Field(default=None, ge=1, le=MAX_AMOUNT_USD)
    strategy: str | None = None  # also cover this strategy's coins: the user is subscribing to it now


@router.get("/permission")
def get_permission(db: Db, user: CurrentUser) -> dict[str, Any]:
    return permission.permission_json(db, user, get_clock().now())


@router.post("/permission/grant")
def grant(db: Db, user: CurrentUser, body: GrantBody | None = None) -> dict[str, Any]:
    now, body = get_clock().now(), body or GrantBody()
    permission.grant(db, user, now, None if body.maxPerTradeUsd is None else to_cents(body.maxPerTradeUsd),
                     None if body.maxPerDayUsd is None else to_cents(body.maxPerDayUsd), body.strategy)
    db.commit()
    catchup.catch_up(db, user.key, now, "grant")  # strategies it stopped catch up now
    return permission.permission_json(db, user, now)


@router.post("/permission/revoke")
def revoke(db: Db, user: CurrentUser) -> dict[str, Any]:
    now = get_clock().now()
    controls.revoke_permission(db, user.key, now, "You turned it off.")
    db.commit()
    return permission.permission_json(db, user, now)
