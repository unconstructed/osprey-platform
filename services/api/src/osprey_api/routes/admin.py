"""Admin switches (Bearer ADMIN_TOKEN, checked in main.py): the kill switch, halting one strategy, and turning real
money for crypto off (never on)."""

from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel
from sqlalchemy import select

from .. import drift, ledger, stockmix
from ..auth import Db
from ..clock import get_clock
from ..coinbase import gate as coinbase_gate
from ..models import StockSubscription, Subscription, set_setting
from ..realcrypto import gate as real_gate
from .internal import known

router = APIRouter()


class OnBody(BaseModel):
    on: bool


class HaltBody(BaseModel):
    halted: bool


@router.get("/admin/drift")
def get_drift(db: Db) -> dict[str, Any]:
    """The live vs backtest check of every crypto model account (drift.py): its colour, the four checks, its live
    line and its expected band. The page at /api/drift-check draws it."""
    return {"strategies": drift.status(db, get_clock().now())}


@router.post("/admin/kill-switch")
def kill_switch(body: OnBody, db: Db) -> dict[str, bool]:
    set_setting(db, "kill_switch", body.on, get_clock().now())
    db.commit()
    return {"ok": True}


@router.post("/admin/strategies/{slug}/halt")
def halt(slug: str, body: HaltBody, db: Db) -> dict[str, bool]:
    """A crypto strategy, or a stock mix (an Osprey mix's slug, or "own-stocks" for every own stock mix)."""
    stock = stockmix.known_mix(slug)
    if not stock:
        known(slug)
    now = get_clock().now()
    set_setting(db, f"halted:{slug}", body.halted, now)
    users = set(db.scalars(select(StockSubscription.user_key).where(StockSubscription.mix == slug,
                                                                    StockSubscription.status != "stopped"))
                if stock else
                db.scalars(select(Subscription.user_key).where(Subscription.strategy == slug,
                                                               Subscription.status != "stopped")))
    name = stockmix.name_of(slug) if stock else slug
    again = (f"{name} can trade again from its next check in the market's hours." if stock else
             f"{slug} can trade again. Trades it missed in the last 24 hours are made within 5 minutes.")
    for key in sorted(users):
        ledger.add_inbox(db, user_key=key, kind="strategy_halted", now=now,
                         title=f"A strategy you follow is {'on hold' if body.halted else 'running again'}",
                         body=(f"{name} is on hold for everyone while we check it. It won't trade until then; "
                               "nothing was sold." if body.halted else again))
    db.commit()
    return {"ok": True}


@router.post("/admin/real-money/crypto/off")
def real_money_crypto_off(db: Db) -> dict[str, Any]:
    """Turns real money for crypto off for every real wallet: nothing new is sent, nothing is sold. It can't turn it
    on: only the owner can, in the app."""
    return {"ok": True, "turnedOff": (real_gate.admin_off(db, get_clock().now())
                                      + coinbase_gate.admin_off(db, get_clock().now()))}
