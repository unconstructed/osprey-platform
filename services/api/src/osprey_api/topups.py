"""Auto top-up: every week (Monday) or month (the 1st), an amount of free cash moves into a crypto strategy, a stock mix
or a stock rule that buys, the same way as when the customer adds money by hand. At 12:00 UTC, before the US stock
market opens.

A top-up is all or nothing. One that can't be made (not enough free cash, a real-money cap) is skipped with an inbox
note, and one due while the strategy or everything is paused is skipped; neither is made up later.
"""

import logging
from collections.abc import Mapping
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from . import ledger, mixnames, scheduler, stockmix
from .broker import BrokerError
from .errors import ApiError, bad_request
from .freepool.recurring import next_run
from .models import AutoTopUp, StockSubscription, Subscription, User, iso
from .money import MAX_AMOUNT_CENTS, MIN_ORDER_CENTS, to_cents, usd
from .trading import subscriptions

log = logging.getLogger(__name__)
HOUR_UTC, MONDAY = 12, 0
RETRY_FOR = timedelta(hours=24)  # while the stock account can't be read


def to_json(session: Session, target_id: str) -> dict[str, Any] | None:
    t = session.get(AutoTopUp, target_id)
    return None if t is None else {"usd": usd(t.usd_cents), "every": t.every, "nextAt": iso(t.next_run_at)}


def save(session: Session, target: Subscription | StockSubscription, change: Mapping[str, Any] | None,
         now: datetime) -> None:
    """Turns it on, changes it ({usd, every}) or turns it off (None). Commits."""
    stock = isinstance(target, StockSubscription)
    if target.status == "stopped":
        raise bad_request("stopped", "This strategy has stopped.")
    if isinstance(target, StockSubscription) and target.mix in stockmix.SELLS_YOURS:
        raise bad_request("bad_change", "This rule only sells shares you hold, so it has no money of its own.")
    t = session.get(AutoTopUp, target.id)
    if change is None:
        if t is None:
            return
        session.delete(t)
        detail = "Auto top-up is off."
    else:
        cents, every = to_cents(change["usd"]), change["every"]
        if not MIN_ORDER_CENTS <= cents <= MAX_AMOUNT_CENTS:
            raise bad_request("bad_amount", "An auto top-up is from $1 to $10,000,000.")
        if t is not None and (t.usd_cents, t.every) == (cents, every):
            return
        if t is None:
            t = AutoTopUp(target_id=target.id, stock=stock, usd_cents=cents, every=every,
                          next_run_at=next_run(every, MONDAY, HOUR_UTC, now))
            session.add(t)
        elif t.every != every:
            t.next_run_at = next_run(every, MONDAY, HOUR_UTC, now)
        t.usd_cents, t.every = cents, every
        detail = f"Auto top-up: ${cents / 100:,.2f} every {every} from your free cash."
    ledger.add_entry(session, user_key=target.user_key, account_id=_account_id(target), kind="subscription_changed",
                     now=now, title=f"Changed {_name(session, target)}", detail=detail, ref_id=target.id)
    session.commit()


def _account_id(target: Subscription | StockSubscription) -> str | None:
    return target.account_id if isinstance(target, Subscription) else None


def _name(session: Session, target: Subscription | StockSubscription) -> str:
    if isinstance(target, Subscription):
        return mixnames.name_of(session, target)
    return stockmix.run_name(target)


def run_due(session: Session, now: datetime) -> None:
    """Job: makes each top-up that is due."""
    for target_id in list(session.scalars(select(AutoTopUp.target_id).where(AutoTopUp.next_run_at <= now))):
        try:
            _run_one(session, target_id, now)
        except Exception:
            log.exception("auto top-up %s failed", target_id)
            session.rollback()


def _run_one(session: Session, target_id: str, now: datetime) -> None:
    t = session.get(AutoTopUp, target_id, populate_existing=True)
    if t is None or t.next_run_at > now:
        return
    target: Subscription | StockSubscription | None = (
        session.get(StockSubscription, target_id, populate_existing=True) if t.stock
        else session.get(Subscription, target_id, populate_existing=True))
    if target is None or target.status == "stopped":
        session.delete(t)
        session.commit()
        return
    due, cents = t.next_run_at, t.usd_cents
    # Its next run is saved with the money (add_money commits both), so a top-up is never made twice.
    t.next_run_at = next_run(t.every, MONDAY, HOUR_UTC, now)
    user = session.get(User, target.user_key, populate_existing=True)
    if user is None or user.paused or target.status != "active":
        session.commit()
        return
    session.flush()
    try:
        if isinstance(target, Subscription):
            subscriptions.add_money(session, user, target, cents, now)
        else:
            stockmix.add_money(session, user, target, cents, now)
    except (ApiError, BrokerError) as e:
        session.rollback()
        if (isinstance(e, BrokerError) or e.status == 503) and now - due < RETRY_FOR:
            return  # tried again at the job's next run
        t.next_run_at = next_run(t.every, MONDAY, HOUR_UTC, now)
        name = _name(session, target)
        ledger.add_inbox(session, user_key=target.user_key, kind="top_up_skipped", now=now,
                         title=f"{name}: auto top-up skipped",
                         body=f"${cents / 100:,.2f} wasn't added. {e.message} The next one is on schedule.")
        session.commit()


scheduler.register("auto_top_ups", 300, run_due)
