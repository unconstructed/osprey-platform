import logging
from typing import Any, Literal

from fastapi import APIRouter, Query

from ..clock import get_clock
from ..errors import ApiError, not_found
from ..models import iso
from ..prices import get_prices
from ..risklevels import CASH

log = logging.getLogger(__name__)
router = APIRouter()


@router.get("/coins")
def coins() -> dict[str, Any]:
    """The coins Demo trades: every coin Coinbase lists against US dollars (the featured ones first), with names."""
    p = get_prices()
    return {"cash": CASH, "coins": [{"coin": c, "name": n, "featured": c in p.featured} for c, n in p.names().items()]}


@router.get("/prices")
def prices() -> dict[str, Any]:
    p, now = get_prices(), get_clock().now()
    quotes = {c: {"price": float(q.price), "at": iso(q.at)} for c in p.coins if (q := p.quote(c)) is not None}
    return {"quotes": quotes, "updatedAt": iso(p.updated_at()), "stale": p.stale(now)}


@router.get("/prices/{coin}/history")
def price_history(coin: str, span: Literal["1d", "1w", "1m", "1y"] = Query("1d", alias="range")) -> dict[str, Any]:
    """A coin's closing prices over a day, week, month or year, oldest first; the last point is the latest price."""
    p = get_prices()
    if coin not in p.coins:
        raise not_found("We don't have prices for that coin.")
    try:
        points = p.history(coin, span, get_clock().now())
    except Exception as e:
        log.warning("price history %s %s: %s", coin, span, e)
        raise ApiError(503, "history_unavailable",
                       "Its price history isn't available right now. Try again in a minute.") from e
    return {"coin": coin, "range": span, "points": [{"t": t, "price": price} for t, price in points]}
