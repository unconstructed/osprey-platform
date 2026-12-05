"""POST /trades: a hand trade in the free pool (any coin in COINS); `all: true` sells all of a coin."""

from typing import Any, Literal

from fastapi import APIRouter
from pydantic import BaseModel, Field

from .. import accounts
from ..auth import CurrentUser, Db
from ..clock import get_clock
from ..errors import bad_request
from ..money import MAX_AMOUNT_USD, MIN_ORDER_CENTS, to_cents
from ..risklevels import TRADE_COINS
from ..trading.intent import TradeIntent
from ..trading.router import submit

router = APIRouter()


class TradeBody(BaseModel):
    coin: str
    side: Literal["buy", "sell"]
    usd: float = Field(gt=0, le=MAX_AMOUNT_USD)
    all: bool = False  # sells only: sell everything held, valued at the server's price (usd is what the app showed)


@router.post("/trades")
def trade(body: TradeBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    now = get_clock().now()
    if body.coin not in TRADE_COINS:
        raise bad_request("unknown_coin", "That coin can't be traded here.")
    if body.all and body.side != "sell":
        raise bad_request("bad_order", "Only a sell can be for everything you hold.")
    cents = to_cents(body.usd)
    if cents < MIN_ORDER_CENTS:
        raise bad_request("too_small", "The smallest order is $1.")
    acc = accounts.current_account(db, user.key, now)
    verb = "Bought" if body.side == "buy" else "Sold"
    result = submit(db, TradeIntent(account_id=acc.id, pool="free", coin=body.coin, side=body.side, usd_cents=cents,
                                    source="manual", mode="now", why=f"{verb} by hand.", sell_all=body.all), now)
    if result.status != "filled" or result.fill is None:
        raise bad_request(result.code or "not_traded", result.reason or "Nothing was traded.")
    return {"fill": result.fill.to_json(), "account": accounts.account_json(db, acc, now)}
