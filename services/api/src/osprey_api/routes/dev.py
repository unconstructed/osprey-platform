"""Developer tools (only when DEV_TOOLS=1, checked in main.py): a test signal and finishing pretend transfers."""

import uuid
from datetime import timedelta
from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel, Field

from .. import bank
from ..auth import CurrentUser, Db
from ..clock import get_clock
from ..errors import bad_request
from ..prices import OFFLINE, get_prices
from ..risklevels import TRADE_COINS
from ..trading import signals
from .internal import known

router = APIRouter()


class TestSignalBody(BaseModel):
    strategy: str
    coin: str
    targetShare: float = Field(ge=0, le=1)
    reason: str | None = Field(None, max_length=500)


@router.post("/dev/test-signal")
def test_signal(body: TestSignalBody, db: Db, user: CurrentUser) -> dict[str, int]:
    """As if from the engine, but only for the caller's own default-settings subscriptions of the strategy (the dev
    box can be reached through a public tunnel)."""
    known(body.strategy)
    if body.coin not in TRADE_COINS:
        raise bad_request("unknown_coin", f"{body.coin} can't be traded.")
    now = get_clock().now()
    price = get_prices().price(body.coin, now)
    if price is None:
        raise bad_request("prices_offline", OFFLINE)
    accepted, _ = signals.take(db, [signals.SignalIn(
        id=f"dev-{uuid.uuid4()}", strategy=body.strategy, coin=body.coin,
        direction="buy" if body.targetShare > 0 else "sell", target_share=body.targetShare,
        reason=body.reason or "Test signal from developer tools (placeholder).", price_at_decision=price,
        created_at=now, expires_at=now + timedelta(minutes=15))], now, origin="dev", user_key=user.key)
    return {"accepted": accepted}


@router.post("/dev/finish-transfers")
def finish_transfers(db: Db, user: CurrentUser) -> dict[str, Any]:
    bank.finish_pending(db, get_clock().now(), force=True, user_key=user.key)  # commits each transfer
    return bank.bank_json(db, user.key)
