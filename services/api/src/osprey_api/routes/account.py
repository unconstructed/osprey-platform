from typing import Any, Literal

from fastapi import APIRouter

from .. import accounts
from ..auth import CurrentUser, Db
from ..clock import get_clock

router = APIRouter()


@router.get("/account")
def get_account(db: Db, user: CurrentUser) -> dict[str, Any]:
    now = get_clock().now()
    out = accounts.account_json(db, accounts.current_account(db, user.key, now), now)
    db.commit()
    return out


@router.post("/account/reset")
def reset(db: Db, user: CurrentUser) -> dict[str, Any]:
    now = get_clock().now()
    return accounts.account_json(db, accounts.reset_account(db, user, now), now)


@router.get("/account/history")
def history(db: Db, user: CurrentUser, range: Literal["1d", "1w", "1m", "all"] = "1d") -> list[dict[str, Any]]:
    now = get_clock().now()
    return accounts.history(db, accounts.current_account(db, user.key, now), range, now)
