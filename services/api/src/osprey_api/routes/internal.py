"""The engine's endpoints (Bearer ENGINE_TOKEN, checked in main.py): signals in, model-account status, and the
subscriptions it decides for with their own settings (the list out, its decisions in)."""

from datetime import UTC, datetime
from decimal import Decimal
from typing import Any, Literal

from fastapi import APIRouter
from osprey_strategies import by_slug
from pydantic import BaseModel, Field

from ..auth import Db
from ..clock import get_clock
from ..errors import bad_request, not_found
from ..risklevels import TRADE_COINS
from ..trading import decisions, signals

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


class DecisionBody(BaseModel):
    subscriptionId: str = Field(min_length=1, max_length=64)
    rev: str = Field(min_length=1, max_length=64)  # from the work list: the settings and state it was decided from
    state: dict[str, Any]
    targets: dict[str, float] | None = None  # none: only the state moved on
    reason: str | None = Field(default=None, max_length=500)
    at: datetime


class DecisionsBody(BaseModel):
    decisions: list[DecisionBody] = Field(max_length=500)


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


@router.get("/internal/strategies/{slug}/work")
def get_work(slug: str, db: Db) -> dict[str, list[dict[str, Any]]]:
    """Every running subscription of this strategy on its own settings (Your own mix: all of them), with the
    decide() state kept for it. The engine decides for each and posts what changed to /internal/decisions."""
    try:
        by_slug(slug)
    except KeyError:
        raise not_found(f"No strategy called {slug!r}.") from None
    return {"subscriptions": decisions.work(db, slug)}


@router.post("/internal/decisions")
def post_decisions(body: DecisionsBody, db: Db) -> dict[str, int]:
    for d in body.decisions:
        shares = (d.targets or {}).values()
        if any(not 0 <= s <= 1 for s in shares) or sum(shares) > 1 + 1e-9:
            raise bad_request("bad_targets", "Target shares must be from 0 to 1 and add up to at most 1.")
        if d.targets is not None and not d.reason:
            raise bad_request("no_reason", "A decision with targets needs its reason.")
    applied, dropped = decisions.take(db, [decisions.DecisionIn(
        subscription_id=d.subscriptionId, rev=d.rev, state=d.state, targets=d.targets, reason=d.reason,
        at=utc(d.at)) for d in body.decisions], get_clock().now())
    return {"applied": applied, "dropped": dropped}
