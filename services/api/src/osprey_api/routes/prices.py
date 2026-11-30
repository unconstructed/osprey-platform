from typing import Any

from fastapi import APIRouter

from ..clock import get_clock
from ..models import iso
from ..prices import get_prices

router = APIRouter()


@router.get("/prices")
def prices() -> dict[str, Any]:
    p, now = get_prices(), get_clock().now()
    quotes = {c: {"price": float(q.price), "at": iso(q.at)} for c in p.coins if (q := p.quote(c)) is not None}
    return {"quotes": quotes, "updatedAt": iso(p.updated_at()), "stale": p.stale(now)}
