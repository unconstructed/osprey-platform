"""The engine's endpoints (Bearer ENGINE_TOKEN, checked in main.py): signals in, model-account status."""

from datetime import UTC, datetime
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter
from osprey_strategies import by_slug
from pydantic import BaseModel, Field

from ..auth import Db
from ..clock import get_clock
from ..errors import bad_request, not_found
from ..risklevels import TRADE_COINS
from ..trading import signals

router = APIRouter()


class SignalBody(BaseModel):
    id: str = Field(min_length=1, max_length=64)
    strategy: str
    coin: str
    direction: Literal["buy", "sell"]
    targetShare: float = Field(ge=0, le=1)
    reason: str = Field(min_length=1, max_length=500)
    priceAtDecision: float = Field(gt=0)
    createdAt: datetime
    expiresAt: datetime


class SignalsBody(BaseModel):
    signals: list[SignalBody] = Field(max_length=500)


class ModelAccountBody(BaseModel):
    startedAt: datetime
    startUsd: float = Field(gt=0)
    valueUsd: float = Field(ge=0)
    maxDrawdownPct: float = Field(ge=0, le=100)
    targets: dict[str, float]
    at: datetime


def utc(t: datetime) -> datetime:
    return t.replace(tzinfo=UTC) if t.tzinfo is None else t.astimezone(UTC)


def known(slug: str) -> None:
    try:
        if by_slug(slug).spec.own:  # your own mix is decided by the API, never by the engine
            raise KeyError(slug)
    except KeyError:
        raise not_found(f"No strategy called {slug!r}.") from None


@router.post("/internal/signals")
def post_signals(body: SignalsBody, db: Db) -> dict[str, int]:
    for s in body.signals:
        known(s.strategy)
        if s.coin not in TRADE_COINS:
            raise bad_request("unknown_coin", f"{s.coin} can't be traded.")
    accepted, duplicates = signals.take(db, [signals.SignalIn(
        id=s.id, strategy=s.strategy, coin=s.coin, direction=s.direction, target_share=s.targetShare,
        reason=s.reason, price_at_decision=Decimal(str(s.priceAtDecision)), created_at=utc(s.createdAt),
        expires_at=utc(s.expiresAt)) for s in body.signals], get_clock().now())
    return {"accepted": accepted, "duplicates": duplicates}


@router.post("/internal/model-accounts/{slug}")
def post_model_account(slug: str, body: ModelAccountBody, db: Db) -> dict[str, bool]:
    known(slug)
    signals.record_model_account(db, slug, started_at=utc(body.startedAt), start_usd=body.startUsd,
                                 value_usd=body.valueUsd, max_drawdown_pct=body.maxDrawdownPct,
                                 targets={c: t for c, t in body.targets.items() if c in TRADE_COINS},
                                 at=utc(body.at))
    db.commit()
    return {"ok": True}
