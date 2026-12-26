"""Crypto in a person's own Coinbase: who may use it, their Coinbase book and its switch.

- The book is a user of its own, "coinbase:<did>" (header X-Osprey-Book: coinbase), a real book like the one of the
  wallet on Base (accounts.is_real): it opens at $0, has its own strategies, rules, recurring buys, limits, permission,
  Activity and inbox, and moves only on what Coinbase says was filled, or on what the account holds (worker.py). The two
  never share money.
- Who: the owner. Customers only once CUSTOMERS is True, and then only those who may connect a broker
  (brokerlinks.allowed).
- The switch: on by typing REAL MONEY, once their connected Coinbase answers and trades crypto; off with one tap, by the
  admin, when Coinbase is disconnected, or at a start where it may not be on. Off: orders not sent yet are cancelled,
  nothing is sold, and an order already sent is still followed and booked.
- The caps are REAL_MONEY_CRYPTO_MAX_TRADE_USD, _MAX_TOTAL_USD, _MAX_DAY_USD and _MAX_GAP_PCT, counted for this book
  alone, and REAL_MONEY_CRYPTO_DRY_RUN holds here too.
"""

from collections.abc import Callable
from datetime import datetime
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import accounts, brokerlinks, ledger, realmoney
from ..broker import BrokerError
from ..clock import get_clock
from ..config import get_settings
from ..errors import ApiError, bad_request, not_found
from ..models import Approval, CoinbaseBook, InboxMessage, RealSwap, User, iso
from ..money import usd
from ..prices import get_prices
from ..realcrypto import book, swaps
from ..realcrypto import gate as base

BOOK = "coinbase"  # X-Osprey-Book
BROKER = "Coinbase"  # its name in brokerlinks.NAMES
CUSTOMERS = False  # True once the owner opens it to customers (CLAUDE.md rule 3)
CASH = "USDC"
MAX_SYMBOL = 10  # real_swaps.coin


# --- who ---

def key_of(did: str) -> str:
    return accounts.COINBASE_PREFIX + did


def own_key(user_key: str) -> str:
    """The person's own Privy user, whose connections these are."""
    return "privy:" + user_key.removeprefix(accounts.COINBASE_PREFIX)


def may_use(did: str) -> bool:
    own = "privy:" + did
    return brokerlinks.allowed(own) and (CUSTOMERS or realmoney.is_owner(own))


def is_open(user_key: str) -> bool:
    return accounts.is_coinbase(user_key) and may_use(user_key.removeprefix(accounts.COINBASE_PREFIX))


def offered(session: Session, did: str) -> bool:
    """For /me: they may use it and have connected Coinbase, so the app shows it."""
    return may_use(did) and bool(brokerlinks.links_at(session, "privy:" + did, BROKER))


def started(session: Session, did: str) -> bool:
    """For /me: they have turned it on at least once."""
    return may_use(did) and row_of(session, key_of(did)) is not None


def waiting(session: Session, did: str) -> tuple[int, int]:
    """(unread messages, trades to approve) on their Coinbase book, for the app while it shows another."""
    key = key_of(did)
    if not started(session, did):
        return 0, 0
    unread = session.scalar(select(func.count()).select_from(InboxMessage).where(
        InboxMessage.user_key == key, InboxMessage.read.is_(False))) or 0
    asked = session.scalar(select(func.count()).select_from(Approval).where(
        Approval.user_key == key, Approval.status == "pending")) or 0
    return unread, asked


def tradable() -> tuple[str, ...]:
    """The coins bought here: every one Coinbase lists against dollars."""
    return tuple(c for c in get_prices().coins if len(c) <= MAX_SYMBOL)


# --- the switch's state ---

def _caps_ok() -> bool:
    s = get_settings()
    trade, total, day = base.caps_cents()
    return (0 < trade <= min(total, day)) and 0 < s.real_money_crypto_max_gap_pct <= base.MAX_GAP_PCT


def row_of(session: Session, user_key: str) -> CoinbaseBook | None:
    return session.get(CoinbaseBook, user_key, populate_existing=True)


def linked(session: Session, row: CoinbaseBook) -> bool:
    return row.link_id in brokerlinks.links_at(session, own_key(row.user_key), BROKER)


def crypto_on(session: Session, user_key: str) -> bool:
    if not is_open(user_key) or not _caps_ok():
        return False
    row = row_of(session, user_key)
    return row is not None and row.crypto_on and linked(session, row)


def _reasons(session: Session, user_key: str) -> list[base.Reason]:
    if not _caps_ok():
        return [base.Reason("bad_caps", "A REAL_MONEY_CRYPTO_* cap on the server is out of range.")]
    if not brokerlinks.links_at(session, own_key(user_key), BROKER):
        return [base.Reason("not_connected", "Connect your Coinbase in Account first.")]
    return []


# --- the routes ---

def status_json(session: Session, user: User) -> dict[str, Any]:
    """GET /real-money on a Coinbase book: the same shape as on the real book, without a wallet or a key."""
    if not is_open(user.key):
        raise not_found()
    s, now, row = get_settings(), get_clock().now(), row_of(session, user.key)
    reasons = _reasons(session, user.key)
    trade, total, day = base.caps_cents()
    of = select(RealSwap).where(RealSwap.user_key == user.key)
    return {"allowed": True, "crypto": {
        "venue": BOOK, "on": crypto_on(session, user.key), "ready": not reasons,
        "reasons": [r.to_json() for r in reasons],
        "caps": {"maxTradeUsd": usd(trade), "maxTotalUsd": usd(total), "maxDayUsd": usd(day),
                 "maxGapPct": s.real_money_crypto_max_gap_pct},
        "coins": [{"coin": c, "token": c, "address": ""} for c in (CASH, *tradable())],
        "chainId": 0, "dryRun": s.real_money_crypto_dry_run, "wallet": None, "signer": None,
        "matchesBooks": None if row is None or row.reconcile_status is None else row.reconcile_status == "ok",
        "changedAt": iso(row.changed_at) if row is not None else None,
        **base._used_json(session, user.key),
        "activeSwaps": [book.to_json(w) for w in session.scalars(
            of.where(RealSwap.status.in_(swaps.ACTIVE)).order_by(RealSwap.queue_no))],
        "recentSwaps": [book.to_json(w) for w in session.scalars(
            of.where(RealSwap.status.not_in(swaps.ACTIVE), RealSwap.done_at > now - base.RECENT)
            .order_by(RealSwap.done_at.desc()).limit(10))],
    }}


def _find_account(session: Session, user_key: str) -> tuple[str, str]:
    """(connection, account) of their Coinbase that trades crypto: it is asked now."""
    own = own_key(user_key)
    found, ids = brokerlinks.reach(session, own), brokerlinks.links_at(session, own, BROKER)
    if found is None or not ids:
        raise ApiError(409, "not_connected", "Connect your Coinbase in Account first.")
    snap, user = found
    try:
        for c in snap.connections(user):
            link = str(c["id"])
            if link not in ids or c.get("disabled") or c.get("type") != "trade":
                continue
            for a in snap.accounts(user, link):
                if a.get("status") in ("closed", "archived"):
                    continue
                try:
                    if snap.crypto_pairs(user, str(a["id"]), "BTC"):
                        return link, str(a["id"])
                except BrokerError as e:  # an account for stocks, say
                    if not 400 <= e.status < 500:
                        raise
    except BrokerError as e:
        raise ApiError(502, "broker_unreachable", e.message) from None
    raise ApiError(409, "coinbase_not_ready", "Your Coinbase doesn't let Osprey trade crypto. Sign in to it again in "
                                              "Account first.")


def switch(session: Session, user: User, on: bool, confirm: str | None, now: datetime) -> None:
    """POST /real-money/crypto on a Coinbase book. Commits."""
    if not is_open(user.key):
        raise not_found()
    acc = accounts.current_account(session, user.key, now)
    if not on:
        with accounts.account_lock(acc.id):
            row = row_of(session, user.key)
            if row is not None and row.crypto_on:
                _off(session, row, acc.id, now, "")
            session.commit()
        return
    if confirm != base.CONFIRM:
        raise bad_request("real_money_confirm", f"Type {base.CONFIRM} to turn on real money for crypto.")
    if crypto_on(session, user.key):
        return
    if not _caps_ok():
        raise ApiError(503, "real_money_off", base.NOT_SET_UP)
    link, account = _find_account(session, user.key)
    with accounts.account_lock(acc.id):
        row = row_of(session, user.key)
        first = row is None
        if row is None:
            row = CoinbaseBook(user_key=user.key, link_id=link, account_id=account, changed_at=now, created_at=now)
            session.add(row)
        row.link_id, row.account_id, row.crypto_on, row.changed_at = link, account, True, now
        row.checked_at = None  # the books follow the account from now
        row.on_in_dry_run = get_settings().real_money_crypto_dry_run
        trade, total, day = (book._money(c) for c in base.caps_cents())
        ledger.add_entry(session, user_key=user.key, account_id=acc.id, kind="real_money", now=now,
                         title="Turned on crypto in your Coinbase",
                         detail=f"Orders in your own Coinbase account: at most {trade} a buy, {total} in coins and "
                                f"{day} traded a day. Osprey can trade there, never send money out.")
        if first:
            base._preset_loss_limits(session, user, acc.id, now)
        session.commit()
    from ..trading import catchup  # (catchup imports the router, which imports this module)

    catchup.catch_up(session, user.key, now, "real_on")


def _off(session: Session, row: CoinbaseBook, account_id: str, now: datetime, why: str) -> None:
    """Turns it off (`why`: a sentence when it wasn't the person). Does not commit; hold the account lock."""
    row.crypto_on, row.changed_at = False, now
    n = book.cancel_queued(session, row.user_key, now, "real_money_off",
                           "Crypto in your Coinbase was turned off before this order was sent. Nothing was traded.")
    cancelled = f" {n} order{'s' if n != 1 else ''} not sent yet {'were' if n != 1 else 'was'} cancelled." if n else ""
    why = f"{why} " if why else ""
    ledger.add_entry(session, user_key=row.user_key, account_id=account_id, kind="real_money", now=now,
                     title="Turned off crypto in your Coinbase",
                     detail=f"{why}Nothing new is sent and nothing was sold.{cancelled} An order already sent finishes "
                            "and is recorded.")
    if why:
        alert(session, row.user_key, kind="real_money_off", now=now, title="Crypto in your Coinbase is off",
              body=f"{why}Nothing was sold. Turn it on again in Account when you're ready.")


def alert(session: Session, user_key: str, *, kind: str, title: str, body: str, now: datetime,
          dedupe_key: str | None = None) -> None:
    """A note the person must see: in the Coinbase book's inbox, and a copy in their own. Does not commit."""
    if ledger.add_inbox(session, user_key=user_key, kind=kind, title=title, body=body, now=now,
                        dedupe_key=dedupe_key) is not None:
        ledger.add_inbox(session, user_key=own_key(user_key), kind=kind, title=f"Coinbase: {title}", body=body, now=now,
                         dedupe_key=None if dedupe_key is None else f"{dedupe_key}:owner")


def _turn_off(session: Session, now: datetime, why: Callable[[CoinbaseBook], str | None]) -> int:
    n = 0
    for key in session.scalars(select(CoinbaseBook.user_key).where(CoinbaseBook.crypto_on.is_(True))).all():
        acc = accounts.current_account(session, key, now)
        with accounts.account_lock(acc.id):
            row = row_of(session, key)
            text = why(row) if row is not None and row.crypto_on else None
            if row is not None and text is not None:
                _off(session, row, acc.id, now, text)
                n += 1
            session.commit()
    return n


def admin_off(session: Session, now: datetime) -> int:
    return _turn_off(session, now, lambda row: "Osprey turned it off.")


def turn_off_where_not_set_up(session: Session, now: datetime) -> int:
    """At each start, as realcrypto's."""
    def why(row: CoinbaseBook) -> str | None:
        if not is_open(row.user_key) or not _caps_ok():
            return "It isn't set up on the server any more, so it was turned off."
        if row.on_in_dry_run and not get_settings().real_money_crypto_dry_run:
            return "The dry run ended, so it was turned off: type REAL MONEY again to trade real money."
        return None

    return _turn_off(session, now, why)


def link_gone(session: Session, user_key: str, link_ids: set[str], now: datetime) -> None:
    """Their Coinbase was disconnected (`user_key`: their own Privy user)."""
    mine = key_of(user_key.removeprefix("privy:"))
    _turn_off(session, now, lambda row: "Your Coinbase was disconnected." if row.user_key == mine
              and row.link_id in link_ids else None)
