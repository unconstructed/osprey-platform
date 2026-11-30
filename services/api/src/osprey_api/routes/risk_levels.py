from typing import Any

from fastapi import APIRouter

from ..risklevels import levels

router = APIRouter()


@router.get("/risk-levels")
def risk_levels() -> list[dict[str, Any]]:
    return levels()
