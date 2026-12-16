"""POST /trades: a hand trade in the free pool (any coin Coinbase lists; a coin the pool holds can still be sold while
Coinbase prices it, after it is no longer listed); `all: true` sells all of a coin.

On the owner's real book (X-Osprey-Book: real) it is a swap on Base: `idempotencyKey` (a UUID the app makes once per
trade) is required, so a retried request never swaps twice, and the answer is {status: "sending", swap, account}:
nothing is booked until the swap's receipt is (poll GET /real-money). A retry gets the same swap, as it is now."""

import uuid
from typing import Any, Literal

from fastapi import APIRouter
from pydantic import BaseModel, Field

from .. import accounts, prices
from ..auth import CurrentUser, Db
from ..clock import get_clock
from ..errors import bad_request
from ..money import MAX_AMOUNT_USD, MIN_ORDER_CENTS, to_cents
from ..realcrypto import book as real_book
from ..trading.intent import TradeIntent
from ..trading.router import submit

router = APIRouter()


class TradeBody(BaseModel):
    coin: str
    side: Literal["buy", "sell"]
    usd: float = Field(gt=0, le=MAX_AMOUNT_USD)
    all: bool = False  # sells only: sell everything held, valued at the server's price (usd is what the app showed)
    idempotencyKey: str | None = Field(default=None, max_length=64)  # the real book only (required there)


@router.post("/trades")
def trade(body: TradeBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    now = get_clock().now()
    if body.all and body.side != "sell":
        raise bad_request("bad_order", "Only a sell can be for everything you hold.")
    cents = to_cents(body.usd)
    if cents < MIN_ORDER_CENTS:
        raise bad_request("too_small", "The smallest order is $1.")
    real = accounts.is_real(user.key)
    acc = accounts.current_account(db, user.key, now)
    if not prices.tradable(body.coin):  # buying needs a coin Coinbase lists; a coin held can still be sold
        free = accounts.get_pool(db, acc.id, "free")
        held = 0 if free is None or body.coin == prices.CASH else accounts.holdings(db, free.id).get(body.coin, 0)
        if body.side == "buy" or held <= 0:
            raise bad_request("unknown_coin", "That coin can't be traded here.")
        if prices.get_prices().price(body.coin, now) is None:
            raise bad_request("no_price", f"Coinbase no longer prices {body.coin}, so it can't be sold right now.")
    key = _key(body.idempotencyKey) if real else None
    verb = "Bought" if body.side == "buy" else "Sold"
    result = submit(db, TradeIntent(account_id=acc.id, pool="free", coin=body.coin, side=body.side, usd_cents=cents,
                                    source="manual", mode="now", why=f"{verb} by hand.", sell_all=body.all,
                                    source_id=acc.id if real else None, decision_key=key), now)
    if real and result.swap is not None:  # queued for Base (a retry of the same key: the same swap, as it is now)
        return {"status": result.status, "swap": real_book.to_json(result.swap),
                "account": accounts.account_json(db, acc, now)}
    if result.status != "filled" or result.fill is None:
        raise bad_request(result.code or "not_traded", result.reason or "Nothing was traded.")
    return {"fill": result.fill.to_json(), "account": accounts.account_json(db, acc, now)}


def _key(text: str | None) -> str:
    """The real book's trade key: a UUID, the same for every retry of one trade."""
    try:
        return str(uuid.UUID(text or ""))
    except ValueError:
        raise bad_request("no_idempotency_key", "A real-money trade needs its own idempotencyKey (a UUID), so a "
                                                "retry never swaps twice.") from None
