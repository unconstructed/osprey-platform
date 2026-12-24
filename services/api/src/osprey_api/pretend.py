"""Paper accounts, and no pretend money anywhere else (owner, 2026-12-23: "i want all this pretend shit in my app off";
2026-12-24: live first, paper as an option).

- A person's own book ("privy:<did>") is real money only: stocks in their own real-money Alpaca account (realmoney.py).
  The pretend crypto account on it refuses every change (`refuse`), and its stock orders never go to a paper account
  (stocks.paper_for). The owner's crypto is the real book (realcrypto/).
- A paper account is a user of its own, "paper:<did>" (users.kind "paper"), opened the first time the app asks with the
  header X-Osprey-Book: paper and that person's Privy token (auth.current_user). It has its own 10,000 USD of paper cash
  for crypto at live prices, strategies, rules, limits, pause, permission, approvals, Activity and inbox; stocks run in
  the person's own Alpaca paper account, once connected. Nothing in it can reach real money: every real-money check asks
  for a "privy:" or "real:" user, and nothing is shared with the live side but the login.
- PRETEND_MONEY=1 puts pretend money back on people's own books, for the tests only.

At the first start with it off, everything pretend that still ran on people's own books is stopped for good
(`stop_all`). Nothing is sold and no row is deleted; Activity and the inbox leave out what came before, except real
money's (`activity_shown`, `inbox_shown`)."""

from datetime import datetime

from fastapi import Request
from sqlalchemy import ColumnElement, and_, or_, select, true
from sqlalchemy.orm import Session

from . import accounts, stocklevels, stockmix, stockrecurring, stocks
from .config import get_settings
from .errors import ApiError
from .models import (
    Account,
    BrokerConnection,
    InboxMessage,
    LedgerEntry,
    RealMoneyRecurring,
    StockOrder,
    StockProfile,
    StockRebalance,
    StockSubscription,
    User,
    get_setting,
    set_setting,
)
from .realcrypto.gate import BOOK_HEADER
from .realmoney import OWNER as REAL

PAPER_BOOK = "paper"  # the X-Osprey-Book header's value for a person's paper account
ENDED_AT = "pretend_money_ended_at"  # platform setting: when it was last turned off, as ISO text; None while on
READS = frozenset({"GET", "HEAD", "OPTIONS"})
GONE = ApiError(403, "pretend_money_off", "This works in your paper account only. Nothing was changed.")
NO_BANK = ApiError(403, "no_bank_here", "There is no bank here. Reset your paper account for new paper cash.")
WHY = "Cancelled when pretend money moved to its own paper account."
COPIED = ("answers", "suggested", "why", "quiz_at", "level", "level_at", "god_asked_at")  # of StockProfile


def on() -> bool:
    return get_settings().pretend_money


def is_off(user_key: str) -> bool:
    """A person's own book, while pretend money is off there: its pretend crypto account is dead."""
    return not on() and not accounts.is_real(user_key) and not accounts.is_paper(user_key)


def refuse(request: Request) -> None:
    """The crypto routes: a change on a person's own book is refused (auth.current_user checks who may use another)."""
    if not on() and request.method not in READS and not request.headers.get(BOOK_HEADER, "").strip():
        raise GONE


def refuse_bank(request: Request) -> None:
    """The pretend bank is for the tests only: a paper account starts with its cash, and Reset gives it again."""
    if not on() and request.method not in READS:
        raise NO_BANK


def paper_user(session: Session, did: str, now: datetime) -> User:
    """A person's paper account, opened the first time it is asked for: with 10,000 USD, their stock level as it is now
    (each side keeps its own from then on), and the Alpaca paper account they had connected, if any."""
    key = accounts.PAPER_PREFIX + did
    user = session.get(User, key)
    if user is not None:
        return user
    with accounts.account_lock(key):  # two first requests at once
        user = session.get(User, key)
        if user is None:
            user = accounts.get_or_create_user(session, key, "paper", now)
            profile = session.get(StockProfile, f"privy:{did}")
            if profile is not None:
                session.add(StockProfile(user_key=key, **{c: getattr(profile, c) for c in COPIED}))
            connection = None if on() else session.get(BrokerConnection, f"privy:{did}")
            if connection is not None:
                connection.user_key = key
            session.commit()
        return user


def _since(session: Session, user_key: str) -> datetime | None:
    """When pretend money left a person's own book, or None: the real book and a paper account are never cut."""
    at = get_setting(session, ENDED_AT) if is_off(user_key) else None
    return datetime.fromisoformat(at) if at else None


def activity_shown(session: Session, user_key: str) -> ColumnElement[bool]:
    """Which lines of a person's Activity show: from before pretend money left their own book, real money's only."""
    start = _since(session, user_key)
    if start is None:
        return true()
    runs = select(StockSubscription.id).where(StockSubscription.user_key == user_key, StockSubscription.owner == REAL)
    refs = (select(StockOrder.id).where(StockOrder.user_key == user_key, StockOrder.owner == REAL), runs,
            select(StockRebalance.id).where(StockRebalance.subscription_id.in_(runs)),
            select(RealMoneyRecurring.recurring_id))
    return or_(LedgerEntry.at > start, LedgerEntry.kind == "real_money",
               and_(LedgerEntry.kind.in_(("broker_connected", "broker_disconnected")),
                    LedgerEntry.title.contains("real-money")),
               *(LedgerEntry.ref_id.in_(r) for r in refs))


def inbox_shown(session: Session, user_key: str) -> ColumnElement[bool]:
    """Which messages of a person's inbox show, the same way: from before, real money's alerts and stock fills only."""
    start = _since(session, user_key)
    if start is None:
        return true()
    fills = select("stock:" + StockOrder.id).where(StockOrder.user_key == user_key, StockOrder.owner == REAL)
    return or_(InboxMessage.at > start, InboxMessage.title.startswith("Real money: "),  # realcrypto/gate.py's alerts
               InboxMessage.dedupe_key.in_(fills))


def apply(session: Session, now: datetime) -> None:
    """At each start (main.create_app): stops what is pretend on people's own books the first time it is off.
    Commits."""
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
    """Stops every pretend strategy, rule, recurring buy and waiting trade on people's own books, and every stock mix,
    rule and recurring buy of theirs in a paper account. Never a paper account's, the real book's or anything in a
    real-money account. Commits."""
    for acc in session.scalars(select(Account).where(Account.status == "open")).all():
        if is_off(acc.user_key):
            with accounts.account_lock(acc.id):
                accounts.stop_automation(session, acc, now, WHY)
                session.commit()
    for run in session.scalars(select(StockSubscription).where(StockSubscription.status.in_(stockmix.LIVE))).all():
        if run.owner != REAL and is_off(run.user_key):
            with accounts.account_lock(stocks.lock_key(stockmix.account_of(run))):
                stockmix.stop_paper(session, run, now, WHY)
                session.commit()
    stockrecurring.stop_paper(session, now, WHY)
    # Paper stock orders still open: no longer followed, as their Alpaca connection moves to the paper account.
    for order in session.scalars(select(StockOrder).where(
            StockOrder.owner != REAL, StockOrder.status.not_in(stocklevels.NOT_OPEN))).all():
        if is_off(order.user_key):
            stocks.untrack(session, order, now, WHY)
    session.commit()
