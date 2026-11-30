"""Admin switches (Bearer ADMIN_TOKEN, checked in main.py): the kill switch and halting one strategy."""

from fastapi import APIRouter
from pydantic import BaseModel
from sqlalchemy import select

from .. import ledger
from ..auth import Db
from ..clock import get_clock
from ..models import Subscription, set_setting
from .internal import known

router = APIRouter()


class OnBody(BaseModel):
    on: bool


class HaltBody(BaseModel):
    halted: bool


@router.post("/admin/kill-switch")
def kill_switch(body: OnBody, db: Db) -> dict[str, bool]:
    set_setting(db, "kill_switch", body.on, get_clock().now())
    db.commit()
    return {"ok": True}


@router.post("/admin/strategies/{slug}/halt")
def halt(slug: str, body: HaltBody, db: Db) -> dict[str, bool]:
    known(slug)
    now = get_clock().now()
    set_setting(db, f"halted:{slug}", body.halted, now)
    users = set(db.scalars(select(Subscription.user_key).where(Subscription.strategy == slug,
                                                               Subscription.status != "stopped")))
    for key in sorted(users):
        ledger.add_inbox(db, user_key=key, kind="strategy_halted", now=now,
                         title=f"A strategy you follow is {'on hold' if body.halted else 'running again'}",
                         body=(f"{slug} is on hold for everyone while we check it. It won't trade until then; "
                               "nothing was sold." if body.halted else
                               f"{slug} can trade again. Trades it missed in the last 24 hours are made within 5 "
                               "minutes."))
    db.commit()
    return {"ok": True}
