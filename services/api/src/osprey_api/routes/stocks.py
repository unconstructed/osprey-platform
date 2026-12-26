"""Stocks in Demo (stocks.py): the market's hours, search, quotes, a stock's price history, the stock account, and
orders; and the real-money switch and caps (realmoney.py: the owner and invited customers). Every answer is 503
stocks_off while the server has no Alpaca key, except GET /stocks/real-money."""

import logging
from typing import Any, Literal

from fastapi import APIRouter, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import select

from .. import realmoney, stocks
from ..auth import LOCAL_ONLY, CurrentUser, Db, from_outside
from ..broker import BrokerError
from ..clock import get_clock
from ..errors import ApiError, not_found
from ..models import StockOrder
from ..money import MAX_AMOUNT_USD, to_cents

log = logging.getLogger(__name__)
router = APIRouter()


def _svc() -> stocks.StockService:
    svc = stocks.get_stocks()
    if not svc.on:
        raise ApiError(503, "stocks_off", stocks.OFF)
    return svc


def _unavailable(e: BrokerError) -> ApiError:
    return ApiError(503, "broker_unavailable", e.message)


@router.get("/stocks/market")
def market() -> dict[str, Any]:
    try:
        return stocks.market_json(_svc().clock(get_clock().now()))
    except BrokerError as e:
        raise _unavailable(e) from None


@router.get("/stocks/search")
def search(q: str = Query("", max_length=40)) -> list[dict[str, Any]]:
    """Up to 20 stocks and funds by symbol or name, with prices; an empty search lists popular ones, funds first."""
    svc, now = _svc(), get_clock().now()
    try:
        found = svc.search(q, now)
    except BrokerError as e:
        raise _unavailable(e) from None
    quotes = svc.quotes([a.symbol for a in found], now)
    return [stocks.quote_json(a.symbol, a.name, quotes.get(a.symbol)) for a in found]


@router.get("/stocks/quotes")
def quotes(symbols: str = Query(..., max_length=600)) -> list[dict[str, Any]]:
    """Comma-separated symbols (at most 50); ones we don't offer are left out."""
    svc, now = _svc(), get_clock().now()
    try:
        assets = svc.assets(now)
    except BrokerError as e:
        raise _unavailable(e) from None
    wanted = [s for s in dict.fromkeys(x.strip().upper() for x in symbols.split(",")) if s in assets][:50]
    got = svc.quotes(wanted, now)
    return [stocks.quote_json(s, assets[s].name, got.get(s)) for s in wanted]


@router.get("/stocks/{symbol}/history")
def history(symbol: str, span: Literal["1d", "1w", "1m", "1y"] = Query("1d", alias="range")) -> dict[str, Any]:
    """Closing prices over the latest trading day, a week, a month or a year, oldest first."""
    svc, now = _svc(), get_clock().now()
    sym = symbol.upper()
    try:
        if svc.asset(sym, now) is None:
            raise not_found("We don't have prices for that stock.")
        points = svc.history(sym, span, now)
    except BrokerError as e:
        log.warning("stock history %s %s: %s", sym, span, e.message)
        raise ApiError(503, "history_unavailable",
                       "Its price history isn't available right now. Try again in a minute.") from None
    return {"symbol": sym, "range": span, "points": [{"t": t, "price": p} for t, p in points]}


@router.get("/stocks/account")
def account(db: Db, user: CurrentUser) -> dict[str, Any]:
    """The paper account stock orders go to: its cash, holdings and the market's hours (the broker's figures)."""
    _svc()
    try:
        return stocks.account_json(db, user, get_clock().now())
    except BrokerError as e:
        raise _unavailable(e) from None


@router.get("/stocks/account-history")
def account_history(db: Db, user: CurrentUser) -> list[dict[str, Any]]:
    """Money in and out of that account and its trades, newest first, as the broker has them."""
    _svc()
    try:
        return stocks.history_json(stocks.broker_for(db, user.key)[1].history())
    except BrokerError as e:
        raise _unavailable(e) from None


class OrderBody(BaseModel):
    symbol: str = Field(min_length=1, max_length=12)
    side: Literal["buy", "sell"]
    usd: float = Field(gt=0, le=MAX_AMOUNT_USD)
    all: bool = False  # sells only: sell every share held (usd is what the app showed)
    realMoney: bool = False  # the app showed REAL MONEY for it (realmoney.check_choice)


@router.post("/stocks/orders")
def place(body: OrderBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    _svc()
    now = get_clock().now()
    order = stocks.place(db, user, body.symbol, body.side, to_cents(body.usd), body.all, now,
                         real_money=body.realMoney)
    return order.to_json()


@router.get("/stocks/real-money")
def real_money(db: Db, user: CurrentUser) -> dict[str, Any]:
    """Your real-money switch and caps for stocks. Anyone who can't use real money: {available: false}, nothing more."""
    out = realmoney.status_json(db, user, get_clock().now())
    db.commit()  # the user row, on a first call
    return out


class RealMoneyBody(BaseModel):
    on: bool
    confirm: str | None = Field(default=None, max_length=40)  # turning on: exactly "REAL MONEY"


@router.post("/stocks/real-money")
def switch_real_money(body: RealMoneyBody, request: Request, db: Db, user: CurrentUser) -> dict[str, Any]:
    """Turns real money for stocks on (with confirm "REAL MONEY") or off. Anyone who can't use real money: 404. The
    owner's (the server's own live key) on only through the port forward (auth.from_outside); off from anywhere. An
    invited customer's own live account works through the tunnel, like the rest of their account."""
    if body.on and realmoney.is_owner(user.key) and from_outside(request):
        raise LOCAL_ONLY
    now = get_clock().now()
    realmoney.switch(db, user, body.on, body.confirm, now)
    return realmoney.status_json(db, user, now)


class RealMoneyCapsBody(BaseModel):
    maxTradeUsd: float | None = Field(default=None, gt=0, le=MAX_AMOUNT_USD)  # None: the server's
    maxTotalUsd: float | None = Field(default=None, gt=0, le=MAX_AMOUNT_USD)


@router.post("/stocks/real-money/caps")
def real_money_caps(body: RealMoneyCapsBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    """Your own caps for real money, never above the server's. Anyone who can't use real money: 404."""
    now = get_clock().now()
    realmoney.set_caps(db, user, None if body.maxTradeUsd is None else to_cents(body.maxTradeUsd),
                       None if body.maxTotalUsd is None else to_cents(body.maxTotalUsd), now)
    return realmoney.status_json(db, user, now)


@router.get("/stocks/orders")
def orders(db: Db, user: CurrentUser, limit: int = Query(50, ge=1, le=200)) -> list[dict[str, Any]]:
    """Your stock orders, newest first, with the broker's latest status."""
    if stocks.get_stocks().on:
        stocks.sync_orders(db, get_clock().now(), user.key)
    rows = db.scalars(select(StockOrder).where(StockOrder.user_key == user.key)
                      .order_by(StockOrder.at.desc()).limit(limit))
    return [o.to_json() for o in rows]
