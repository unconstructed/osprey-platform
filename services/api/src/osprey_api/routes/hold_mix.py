"""Hold this mix: view, save, preview, rebalance now. The user's own mix, not our strategy."""

from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel

from ..auth import CurrentUser, Db
from ..clock import get_clock
from ..freepool import holdmix

router = APIRouter()


class HoldMixBody(BaseModel):
    enabled: bool | None = None
    cryptoSharePct: float | None = None
    btcSplitPct: float | None = None
    bandPct: int | None = None
    capPer30d: int | None = None
    resetDays: int | None = None
    mode: str | None = None


class PreviewBody(BaseModel):
    cryptoSharePct: float
    btcSplitPct: float
    bandPct: int | None = None


@router.get("/hold-mix")
def get_mix(db: Db, user: CurrentUser) -> dict[str, Any]:
    return holdmix.to_json(holdmix.get_or_default(db, user, get_clock().now()))


@router.put("/hold-mix")
def save_mix(body: HoldMixBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    fields = {k: getattr(body, k) for k in body.model_fields_set}
    return holdmix.to_json(holdmix.save(db, user, get_clock().now(), fields))


@router.post("/hold-mix/preview")
def preview(body: PreviewBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    return holdmix.preview(db, user, get_clock().now(), body.cryptoSharePct, body.btcSplitPct, body.bandPct)


@router.post("/hold-mix/rebalance")
def rebalance(db: Db, user: CurrentUser) -> dict[str, Any]:
    return {"results": [r.to_json() for r in holdmix.rebalance_now(db, user, get_clock().now())]}
