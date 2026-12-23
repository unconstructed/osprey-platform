"""Pretend money is off (owner, 2026-12-23: "i want all this pretend shit in my app off"). Only real money is left: the
owner's real book for crypto (realcrypto/) and each person's own real-money Alpaca account for stocks (realmoney.py).

PRETEND_MONEY=1 brings it back on a test server (the tests run with it). While it is off, the default:

- the pretend crypto account, its bank, strategies, rules, recurring buys and approvals refuse every change (`refuse`);
- a stock order, mix, rule or recurring buy never goes to a paper account (stocks.paper_for);
- a loss limit never reads the pretend account (trading/controls.py);
- Activity and the inbox leave out everything from before it went off (`since`): it was all pretend. The rows stay.

At the first start with it off, everything pretend that still ran is stopped for good (`stop_all`). Nothing is sold."""

from datetime import datetime

from fastapi import Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from . import accounts, stockmix, stockrecurring, stocks
from .config import get_settings
from .errors import ApiError
from .models import Account, StockSubscription, get_setting, set_setting
from .realcrypto.gate import BOOK_HEADER

ENDED_AT = "pretend_money_ended_at"  # platform setting: when it was last turned off, as ISO text; None while on
READS = frozenset({"GET", "HEAD", "OPTIONS"})
GONE = ApiError(403, "pretend_money_off", "Pretend money is gone from Osprey. Nothing was changed.")
WHY = "Cancelled when pretend money was removed from Osprey."


def on() -> bool:
    return get_settings().pretend_money


def refuse(request: Request) -> None:
    """The crypto and bank routes: a change on anything but the real book is refused while pretend money is off."""
    if not on() and request.method not in READS and not request.headers.get(BOOK_HEADER, "").strip():
        raise GONE


def since(session: Session, user_key: str) -> datetime | None:
    """Where a person's Activity and inbox start, or None for all of it. The real book is never cut."""
    if on() or accounts.is_real(user_key):
        return None
    at = get_setting(session, ENDED_AT)
    return datetime.fromisoformat(at) if at else None


def apply(session: Session, now: datetime) -> None:
    """At each start (main.create_app): stops what is pretend the first time it is off. Commits."""
    if on():
        if get_setting(session, ENDED_AT):
            set_setting(session, ENDED_AT, None, now)
            session.commit()
        return
    if get_setting(session, ENDED_AT):
        return
    stop_all(session, now)
    set_setting(session, ENDED_AT, now.isoformat(), now)
    session.commit()


def stop_all(session: Session, now: datetime) -> None:
    """Stops every pretend strategy, rule, recurring buy and waiting trade, and every stock mix, rule and recurring buy
    in a paper account. Never the real book or anything in a real-money account. Commits."""
    for acc in session.scalars(select(Account).where(Account.status == "open")).all():
        if not accounts.is_real(acc.user_key):
            with accounts.account_lock(acc.id):
                accounts.stop_automation(session, acc, now, WHY)
                session.commit()
    for run in session.scalars(select(StockSubscription).where(StockSubscription.status.in_(stockmix.LIVE))).all():
        if run.owner != stocks.realmoney.OWNER:
            with accounts.account_lock(stocks.lock_key(stockmix.account_of(run))):
                stockmix.stop_paper(session, run, now, WHY)
                session.commit()
    stockrecurring.stop_paper(session, now, WHY)
    session.commit()
