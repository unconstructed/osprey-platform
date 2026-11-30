from typing import Any

from fastapi import APIRouter

from ..models import iso
from ..prices import get_prices

router = APIRouter()


@router.get("/health")
def health() -> dict[str, Any]:
    return {"ok": True, "pricesUpdatedAt": iso(get_prices().updated_at())}
