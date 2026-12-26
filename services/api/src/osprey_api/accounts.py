"""Users, accounts, pools and sleeves, valuation, value snapshots and history.

Money changes for one account hold account_lock(account_id) until they commit.

The owner's real book for crypto (realcrypto/gate.py) is a user of its own, "real:<did>": its account opens at $0
(never pretend cash), can't be reset, and its trades move the books only from a chain receipt.
"""

import threading
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime, time, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from . import ledger, mixnames, scheduler
from .errors import ApiError, bad_request
from .models import (
    Account,
    Approval,
    Holding,
    Pool,
    RecurringBuy,
    Rule,
    Subscription,
    Transfer,
    User,
    ValueSnapshot,
    iso,
)
from .money import START_CENTS, fee_cents, holdings_of, qty, usd, value_cents
from .prices import get_prices
from .realcrypto import swaps as real_swaps

REAL_PREFIX = "real:"  # the owner's real book for crypto: user key "real:<did>", users.kind "real"
COINBASE_PREFIX = "coinbase:"  # their crypto at Coinbase (coinbase/gate.py): "coinbase:<did>", kind "coinbase"
PAPER_PREFIX = "paper:"  # a person's paper account (pretend.py): user key "paper:<did>", users.kind "paper"

_locks: dict[str, threading.RLock] = {}
_locks_guard = threading.Lock()


@contextmanager
def account_lock(account_id: str) -> Iterator[None]:
    """Serializes money changes for one account (in-process, re-entrant). Commit before leaving it."""
    with _locks_guard:
        lock = _locks.setdefault(account_id, threading.RLock())
    with lock:
        yield


# --- users and accounts ---

def is_real(user_key: str) -> bool:
    """A real book for crypto (real money), not a pretend-money account: the wallet on Base's, or Coinbase's."""
    return user_key.startswith((REAL_PREFIX, COINBASE_PREFIX))


def is_coinbase(user_key: str) -> bool:
    """The real book of a person's own Coinbase account (coinbase/)."""
    return user_key.startswith(COINBASE_PREFIX)


def is_paper(user_key: str) -> bool:
    """A person's paper account (pretend.py): a user of its own, never real money."""
    return user_key.startswith(PAPER_PREFIX)


def get_or_create_user(session: Session, key: str, kind: str, now: datetime, email: str | None = None) -> User:
    user = session.get(User, key)
    if user is None:
        try:
            user = User(key=key, kind=kind, email=email, created_at=now)
            session.add(user)
            session.flush()
            open_account(session, key, now)
            session.commit()
        except IntegrityError:  # two first requests at once: the other one created it
            session.rollback()
            user = session.get(User, key)
            assert user is not None
    return user


def open_account(session: Session, user_key: str, now: datetime) -> Account:
    """A new account with 10,000 USD of pretend money; the real book's starts at $0."""
    start = 0 if is_real(user_key) else START_CENTS
    acc = Account(user_key=user_key, opened_at=now, start_cents=start)
    session.add(acc)
    session.flush()
    session.add(Pool(account_id=acc.id, key="free", kind="free", cash_cents=start, created_at=now))
    session.flush()
    return acc


def current_account(session: Session, user_key: str, now: datetime) -> Account:
    """The user's open account (one is opened if there is none)."""
    acc = session.scalars(select(Account).where(Account.user_key == user_key, Account.status == "open")).first()
    return acc or open_account(session, user_key, now)


def stop_automation(session: Session, acc: Account, now: datetime, why: str) -> None:
    """Stops an account's strategies, rules and recurring buys for good and skips its waiting trades (`why`). Nothing
    is sold. Does not commit; hold the account's lock."""
    for sub in session.scalars(select(Subscription).where(Subscription.account_id == acc.id,
                                                          Subscription.status != "stopped")):
        sub.status, sub.stopped_at = "stopped", now
    for rule in session.scalars(select(Rule).where(Rule.account_id == acc.id, Rule.status != "deleted")):
        rule.status = "deleted"
    for rb in session.scalars(select(RecurringBuy).where(RecurringBuy.account_id == acc.id,
                                                         RecurringBuy.status != "deleted")):
        rb.status = "deleted"
    for a in session.scalars(select(Approval).where(Approval.account_id == acc.id, Approval.status == "pending")):
        a.status, a.decided_at, a.status_reason = "skipped", now, why
        ledger.close_approval_message(session, a.id, a.status)


def reset_account(session: Session, user: User, now: datetime) -> Account:
    """Closes the open account (its rows stay) and opens a new one with 10,000 USD. Commits. Never the real book."""
    if is_real(user.key):
        raise ApiError(403, "not_on_real_money", "A real-money account can't be reset.")
    old = current_account(session, user.key, now)
    with account_lock(old.id):
        old.status, old.closed_at = "closed", now
        stop_automation(session, old, now, "Cancelled when you reset your account.")
        session.flush()
        new = open_account(session, user.key, now)
        ledger.add_entry(session, user_key=user.key, account_id=new.id, kind="account_reset", now=now,
                         title="Account reset", detail="Started again with $10,000.00 of paper money.",
                         amount_cents=START_CENTS)
        session.commit()
    return new


# --- pools ---

def waiting_sells(session: Session, account_id: str, key: str) -> list[Approval]:
    """A pool's sells still waiting for the user's OK (Approve each trade), oldest first."""
    return list(session.scalars(select(Approval).where(
        Approval.account_id == account_id, Approval.pool_key == key, Approval.side == "sell",
        Approval.status == "pending").order_by(Approval.created_at)))


def waiting_cash_cents(session: Session, account_id: str, key: str) -> int:
    """The cash a pool's waiting sells would bring in, after the fee: a buy asked beside them may count on it. On the
    real book, also its sells in flight on Base (realcrypto.swaps.sell_cash_cents)."""
    waiting = sum(a.usd_cents - fee_cents(a.usd_cents) for a in waiting_sells(session, account_id, key))
    acc = session.get(Account, account_id)
    if acc is not None and is_real(acc.user_key):
        waiting += real_swaps.sell_cash_cents(session, account_id, key)
    return waiting


def get_pool(session: Session, account_id: str, key: str = "free") -> Pool | None:
    """An open pool: "free" or a subscription id. Re-read from the database (call inside account_lock)."""
    return session.scalars(select(Pool).where(Pool.account_id == account_id, Pool.key == key,
                                              Pool.closed_at.is_(None))
                           .execution_options(populate_existing=True)).first()


def free_pool(session: Session, account_id: str) -> Pool:
    pool = get_pool(session, account_id, "free")
    if pool is None:
        raise RuntimeError(f"account {account_id} has no free pool")
    return pool


def open_pools(session: Session, account_id: str) -> list[Pool]:
    return list(session.scalars(select(Pool).where(Pool.account_id == account_id, Pool.closed_at.is_(None))
                                .order_by(Pool.created_at)))


def holdings(session: Session, pool_id: str) -> dict[str, int]:
    """coin -> qty_e12 (only non-zero)."""
    rows = session.scalars(select(Holding).where(Holding.pool_id == pool_id)
                           .execution_options(populate_existing=True))
    return {h.coin: h.qty_e12 for h in rows if h.qty_e12}


def set_holding(session: Session, pool_id: str, coin: str, qty_e12: int) -> None:
    h = session.get(Holding, (pool_id, coin))
    if qty_e12 <= 0:
        if h is not None:
            session.delete(h)
    elif h is None:
        session.add(Holding(pool_id=pool_id, coin=coin, qty_e12=qty_e12))
    else:
        h.qty_e12 = qty_e12
    session.flush()


def move_cash(session: Session, from_pool: Pool, to_pool: Pool, cents: int) -> None:
    if cents > from_pool.cash_cents:
        raise bad_request("not_enough_cash", "Not enough free cash for that.")
    from_pool.cash_cents -= cents
    to_pool.cash_cents += cents
    session.flush()


def open_sleeve(session: Session, account_id: str, subscription_id: str, cents: int, now: datetime) -> Pool:
    """Moves `cents` of free cash into a new sleeve for the subscription (call inside account_lock)."""
    free = free_pool(session, account_id)
    sleeve = Pool(account_id=account_id, key=subscription_id, kind="sleeve", cash_cents=0, created_at=now)
    session.add(sleeve)
    session.flush()
    move_cash(session, free, sleeve, cents)
    return sleeve


def close_sleeve(session: Session, account_id: str, subscription_id: str, now: datetime) -> None:
    """Moves the sleeve's cash and coins back to the free pool; nothing is sold (call inside account_lock)."""
    sleeve = get_pool(session, account_id, subscription_id)
    if sleeve is None:
        return
    free = free_pool(session, account_id)
    free_qty = holdings(session, free.id)
    for coin, q in holdings(session, sleeve.id).items():
        set_holding(session, free.id, coin, free_qty.get(coin, 0) + q)
        set_holding(session, sleeve.id, coin, 0)
    move_cash(session, sleeve, free, sleeve.cash_cents)
    sleeve.closed_at = now
    session.flush()


# --- valuation ---

def pool_value_cents(session: Session, pool: Pool, prices: dict[str, Decimal] | None = None) -> int | None:
    return value_cents(pool.cash_cents, holdings(session, pool.id), prices or get_prices().latest_prices())


def account_value_cents(session: Session, account_id: str, prices: dict[str, Decimal] | None = None) -> int | None:
    prices = prices or get_prices().latest_prices()
    total = 0
    for pool in open_pools(session, account_id):
        v = pool_value_cents(session, pool, prices)
        if v is None:
            return None
        total += v
    return total


def snapshot(session: Session, account_id: str, now: datetime) -> int | None:
    """Stores the account's value now (after trades and every 5 minutes)."""
    v = account_value_cents(session, account_id)
    if v is not None:
        session.add(ValueSnapshot(account_id=account_id, at=now, value_cents=v))
    return v


def snapshot_all(session: Session, now: datetime) -> None:
    for acc_id in session.scalars(select(Account.id).where(Account.status == "open")).all():
        with account_lock(acc_id):  # no trade between reading the cash and the coins
            snapshot(session, acc_id, now)
            session.commit()


def net_cash_in_cents(session: Session, account_id: str, since: datetime | None = None) -> int:
    """Completed deposits and card top-ups minus cash-outs (taken out at request)."""
    total = 0
    for t in session.scalars(select(Transfer).where(Transfer.account_id == account_id)):
        if t.kind == "withdrawal" and (since is None or t.created_at >= since):
            total -= t.usd_cents
        elif t.kind != "withdrawal" and t.completed_at and (since is None or t.completed_at >= since):
            total += t.usd_cents
    return total


def value_at_or_before(session: Session, account_id: str, t: datetime) -> int | None:
    return session.scalars(select(ValueSnapshot.value_cents).where(
        ValueSnapshot.account_id == account_id, ValueSnapshot.at <= t).order_by(ValueSnapshot.at.desc())).first()


def account_json(session: Session, acc: Account, now: datetime) -> dict[str, Any]:
    """The API's Account. dayStartUsd is the base of today's change and of the daily loss limit (cash added or
    taken out today is left out of both); tradedTodayUsd counts toward the user's most per day, if they set one."""
    from .trading.execute import traded_today_cents  # here: trading imports this module
    prices = get_prices().latest_prices()
    free: dict[str, Any] = {"cash": 0.0, "qty": {}}
    sleeves: list[dict[str, Any]] = []
    total_cash, total_qty = 0, dict[str, int]()
    total: int | None = 0
    for pool in open_pools(session, acc.id):
        q = holdings(session, pool.id)
        v = value_cents(pool.cash_cents, q, prices)
        total = None if total is None or v is None else total + v
        total_cash += pool.cash_cents
        for coin, n in q.items():
            total_qty[coin] = total_qty.get(coin, 0) + n
        view = {"cash": usd(pool.cash_cents), "qty": {c: qty(n) for c, n in q.items()}}
        if pool.kind == "free":
            free = view
        else:
            sub = session.get(Subscription, pool.key)
            sleeves.append(view | {"subscriptionId": pool.key, "strategy": sub.strategy if sub else "",
                                   "name": mixnames.name_of(session, sub) if sub else "",
                                   "allocationUsd": usd(sub.allocation_cents if sub else 0), "valueUsd": usd(v)})
    day_start = datetime.combine(now.date(), time(0), now.tzinfo)
    base = value_at_or_before(session, acc.id, day_start)
    if base is not None:
        base_net = net_cash_in_cents(session, acc.id, day_start)
    elif acc.opened_at >= day_start:
        base, base_net = acc.start_cents, net_cash_in_cents(session, acc.id)
    else:
        base_net = 0
    pending_out = session.scalar(select(func.coalesce(func.sum(Transfer.usd_cents), 0)).where(
        Transfer.account_id == acc.id, Transfer.kind == "withdrawal", Transfer.status == "pending")) or 0
    return {
        "id": acc.id, "startedAt": iso(acc.opened_at), "startUsd": usd(acc.start_cents), "free": free,
        "sleeves": sleeves, "totalValueUsd": usd(total),
        "dayChangeUsd": None if total is None or base is None else usd(total - base - base_net),
        "dayStartUsd": None if base is None else usd(base),
        "tradedTodayUsd": usd(traded_today_cents(session, acc.user_key, now)),
        "pnlUsd": None if total is None else usd(total - acc.start_cents - net_cash_in_cents(session, acc.id)),
        "pendingCashOutUsd": usd(int(pending_out)), "holdings": holdings_of(total_cash, total_qty, prices),
    }


RANGES = {"1d": timedelta(days=1), "1w": timedelta(days=7), "1m": timedelta(days=30), "all": None}
MAX_POINTS = 500


def history(session: Session, acc: Account, range_: str, now: datetime) -> list[dict[str, Any]]:
    """The account's value over time, oldest first: [{t: unix seconds, v: USD}], ending with the value now."""
    span = RANGES[range_]
    q = select(ValueSnapshot.at, ValueSnapshot.value_cents).where(ValueSnapshot.account_id == acc.id)
    if span is not None:
        q = q.where(ValueSnapshot.at >= now - span)
    rows = [(at, v) for at, v in session.execute(q.order_by(ValueSnapshot.at))]
    if len(rows) > MAX_POINTS:
        step = len(rows) / MAX_POINTS
        rows = [rows[int(i * step)] for i in range(MAX_POINTS)]
    points = [{"t": int(at.timestamp()), "v": usd(v)} for at, v in rows]
    v_now = account_value_cents(session, acc.id)
    if v_now is not None:
        points.append({"t": int(now.timestamp()), "v": usd(v_now)})
    return points


scheduler.register("value_snapshots", 300, snapshot_all)
