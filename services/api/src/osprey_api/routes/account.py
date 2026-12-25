from typing import Any, Literal

from fastapi import APIRouter

from .. import accounts, bank
from ..auth import CurrentUser, Db
from ..clock import get_clock
from ..errors import ApiError
from ..money import to_cents
from .bank import AmountBody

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


@router.post("/account/cash")
def add_cash(body: AmountBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    """Paper cash, there at once. It counts as money put in, so it is never a gain."""
    if accounts.is_real(user.key):
        raise ApiError(403, "not_on_real_money", "Send USDC to your wallet to add real money.")
    now = get_clock().now()
    bank.transfer(db, user, "paper", to_cents(body.usd), now)
    return accounts.account_json(db, accounts.current_account(db, user.key, now), now)


@router.get("/account/history")
def history(db: Db, user: CurrentUser, range: Literal["1d", "1w", "1m", "all"] = "1d") -> list[dict[str, Any]]:
    now = get_clock().now()
    return accounts.history(db, accounts.current_account(db, user.key, now), range, now)
