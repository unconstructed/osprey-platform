"""Reconciliation: each person's wallet on Base against Osprey's books, run by the swap worker every 5 minutes (on or
off: the server still reads balances while crypto is off, so the books stay true). Nothing is signed or sent here.

- It runs only while the wallet is quiet: no swap on its way, and none ended in the last 10 minutes (time for a
  lagging RPC node to catch up with a receipt already booked). Then the chain is read at one block and each coin is
  compared with the books: every pool's cash (USDC) or coins, together.
- A read from a node that is behind (its block is older than the last reconciliation) is dropped: it would book money
  that already came in as sent out again, and then as received a second time.
- A difference worth less than $0.05 is left alone (the books are rounded so they never show more than the chain).
  Rounding adds up over many swaps: up to $0.50 of USDC too much goes back into free cash as "Small change", which is
  no deposit.
- More on chain: coins or USDC came in from outside Osprey. They go to the free pool as a completed deposit (a
  transfers row, so net cash in, and the loss limits with it, count it) and Activity says "Received on Base". Coins
  from outside have no purchase price in Osprey (rules' take profit and trailing stop leave them alone).
- Less on chain: they left the wallet outside Osprey ("Sent from Base", a completed withdrawal), taken from the free
  pool. What the free pool can't cover is a shortfall: the wallet is "short", every real trade is refused
  (risk: wallet_short), automatic trading pauses (Pause everything, reason wallet_short) and the person is told once.
  It reads "ok" again once the coins are back.
The result is kept on real_wallets (balances, status ok | drift | short, the differences) for GET /real-money.
"""

import logging
import math
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from .. import accounts, ledger
from ..models import LedgerEntry, RealSwap, RealWallet, Transfer, User, iso
from ..money import value_cents_of
from ..prices import get_prices
from . import book, gate, swaps
from . import calldata as cd
from .chain import Chain, ChainError
from .coins import CASH, RealCoin, by_coin, watched

log = logging.getLogger(__name__)
EVERY = timedelta(minutes=5)
QUIET = timedelta(minutes=10)
TOLERANCE_CENTS = 5
SMALL_CHANGE_CENTS = 50
CAME_IN = "came into your wallet from outside Osprey"
SHORT = ("Your wallet on Base holds less than Osprey's books, even after taking what left it from your free cash. "
         "Automatic trading is paused and no real swap is made until the coins are back. Nothing was sold.")


def due(row: RealWallet, now: datetime) -> bool:
    return bool(row.address) and (row.reconciled_at is None or now - row.reconciled_at >= EVERY)


def busy(session: Session, user_key: str, now: datetime) -> bool:
    """A swap is on its way, or one ended in the last 10 minutes."""
    return session.scalars(select(RealSwap.id).where(RealSwap.user_key == user_key, or_(
        RealSwap.status.in_(swaps.ACTIVE), RealSwap.done_at > now - QUIET)).limit(1)).first() is not None


def run(session: Session, chain: Chain, user_key: str, now: datetime) -> str | None:
    """Reconciles one wallet. Returns its status (ok | drift | short), or None when it was skipped (busy, no wallet,
    or the chain couldn't be read: tried again next time). Commits."""
    row = session.get(RealWallet, user_key, populate_existing=True)
    if row is None or not row.address or busy(session, user_key, now):
        return None
    address = row.address
    try:
        read = watched(row.balances, _booked_coins(session, user_key, now))
        snap = chain.snapshot(address, [c.address for c in read])
    except ChainError as e:  # never the user key in logs: it carries the owner's DID
        log.warning("reconcile of a wallet: chain read failed (%s)", e.code)
        return None
    acc = accounts.current_account(session, user_key, now)
    with accounts.account_lock(acc.id):
        row = session.get(RealWallet, user_key, populate_existing=True)
        if row is None or busy(session, user_key, now):
            session.commit()
            return None
        if row.reconciled_at is not None and snap.time < int(row.reconciled_at.timestamp()):
            log.warning("reconcile of a wallet: the node is behind (block %d), read dropped", snap.block)
            session.commit()
            return None
        on_chain = {c.coin: snap.balances.get(cd.address(c.address), 0) for c in read}
        was = row.reconcile_status
        status, diff = _compare(session, acc.id, user_key, on_chain, now)
        row.balances = {c: str(units) for c, units in on_chain.items()}
        row.reconciled_at, row.reconcile_status, row.diff = now, status, diff
        if status == "short" and was != "short":
            _short(session, user_key, diff, now)
        session.commit()
    return status


def _booked_coins(session: Session, user_key: str, now: datetime) -> set[str]:
    """The coins Osprey's books hold (any open pool, units above 0) for the real account."""
    acc = accounts.current_account(session, user_key, now)
    return {coin for p in accounts.open_pools(session, acc.id)
            for coin, q in accounts.holdings(session, p.id).items() if q > 0}


def _compare(session: Session, account_id: str, user_key: str, on_chain: dict[str, int],
             now: datetime) -> tuple[str, dict[str, Any]]:
    """Each coin's chain balance against the books; what came in or left outside Osprey is booked. Returns the status
    and what still differs ({coin: {chain, books, usd}}). Hold the account lock."""
    status, diff = "ok", dict[str, Any]()
    for coin in (c for c in map(by_coin, on_chain) if c is not None):
        books = _book_units(session, account_id, coin)
        gap = on_chain[coin.coin] - books
        price = get_prices().price(coin.coin, now)
        if gap == 0:
            continue
        if price is None:  # can't be valued now: shown, booked next time
            diff[coin.coin] = {"chain": str(on_chain[coin.coin]), "books": str(books), "usd": None}
            status = "drift" if status == "ok" else status
            continue
        cents = _cents(abs(gap), coin, price)
        if cents < TOLERANCE_CENTS:
            continue
        left = gap - (_received(session, account_id, user_key, coin, gap, price, now) if gap > 0 else
                      -_sent(session, account_id, user_key, coin, -gap, price, now))
        if left == 0 or _cents(abs(left), coin, price) < TOLERANCE_CENTS:
            continue
        diff[coin.coin] = {"chain": str(on_chain[coin.coin]), "books": str(on_chain[coin.coin] - left),
                           "usd": round(_cents(abs(left), coin, price) / 100 * (1 if left > 0 else -1), 2)}
        if left < 0:
            status = "short"
        elif status == "ok":
            status = "drift"
    return status, diff


def _book_units(session: Session, account_id: str, coin: RealCoin) -> int:
    """What every open pool holds of `coin` together, in the token's base units."""
    pools = accounts.open_pools(session, account_id)
    if coin.coin == CASH:
        return book.usdc_units(sum(p.cash_cents for p in pools))
    return book.units_of_e12(sum(accounts.holdings(session, p.id).get(coin.coin, 0) for p in pools), coin.decimals)


def _cents(units: int, coin: RealCoin, price: Decimal) -> int:
    return math.floor(Decimal(units) / 10**coin.decimals * price * 100)


def _received(session: Session, account_id: str, user_key: str, coin: RealCoin, units: int, price: Decimal,
              now: datetime) -> int:
    """`units` came into the wallet from outside Osprey: into the free pool (rounded down). Returns the units booked."""
    free = accounts.free_pool(session, account_id)
    if coin.coin == CASH:
        cents = book.cents_of_usdc(units)
        free.cash_cents += cents
        booked, value = book.usdc_units(cents), cents
    else:
        e12 = book.e12_of_units(units, coin.decimals)
        accounts.set_holding(session, free.id, coin.coin, accounts.holdings(session, free.id).get(coin.coin, 0) + e12)
        booked, value = book.units_of_e12(e12, coin.decimals), math.floor(value_cents_of(e12, price))
    if booked <= 0:
        return 0
    if coin.coin == CASH and value < SMALL_CHANGE_CENTS:
        ledger.add_entry(session, user_key=user_key, account_id=account_id, kind="real_money", now=now,
                         title="Small change", amount_cents=value,
                         detail=f"{_money(value)} of USDC in your wallet wasn't in Osprey's books, which round each "
                                "swap to the cent. It's in your free cash.")
        return booked
    t = _transfer(session, account_id, user_key, "deposit", value, now)
    amount = _amount(booked, coin)
    what = "your free cash" if coin.coin == CASH else "your free coins. Coins from outside Osprey have no purchase " \
                                                       "price here, so rules that sell at a profit leave them alone"
    ledger.add_entry(session, user_key=user_key, account_id=account_id, kind="chain_in", now=now,
                     title="Received on Base", ref_id=t.id, amount_cents=value,
                     detail=f"{amount} {CAME_IN} (worth {_money(value)} now). It's in "
                            f"{what}.")
    accounts.snapshot(session, account_id, now)
    return booked


def received_usdc(session: Session, user_key: str, limit: int = 10) -> list[LedgerEntry]:
    """The last USDC that came into the wallet from outside Osprey, newest first, as _received booked it."""
    return list(session.scalars(select(LedgerEntry).where(
        LedgerEntry.user_key == user_key, LedgerEntry.kind == "chain_in",
        LedgerEntry.detail.like(f"% {CASH} {CAME_IN}%")).order_by(LedgerEntry.seq.desc()).limit(limit)))


def _sent(session: Session, account_id: str, user_key: str, coin: RealCoin, units: int, price: Decimal,
          now: datetime) -> int:
    """`units` left the wallet outside Osprey: taken from the free pool, as far as it goes (rounded up). Returns the
    units booked."""
    free = accounts.free_pool(session, account_id)
    if coin.coin == CASH:
        cents = min(book.cents_of_usdc(units, up=True), free.cash_cents)
        free.cash_cents -= cents
        booked, value = min(book.usdc_units(cents), units), cents
    else:
        held = accounts.holdings(session, free.id).get(coin.coin, 0)
        e12 = min(book.e12_of_units(units, coin.decimals, up=True), held)
        left = held - e12
        if left and book.units_of_e12(left, coin.decimals) == 0:
            e12, left = held, 0
        accounts.set_holding(session, free.id, coin.coin, left)
        booked, value = min(book.units_of_e12(e12, coin.decimals), units), math.ceil(value_cents_of(e12, price))
    if booked <= 0:
        return 0
    t = _transfer(session, account_id, user_key, "withdrawal", value, now)
    ledger.add_entry(session, user_key=user_key, account_id=account_id, kind="chain_out", now=now,
                     title="Sent from Base", ref_id=t.id, amount_cents=value,
                     detail=f"{_amount(booked, coin)} left your wallet outside Osprey (worth {_money(value)} now). It "
                            "was taken from your free " + ("cash." if coin.coin == CASH else "coins."))
    accounts.snapshot(session, account_id, now)
    return booked


def _transfer(session: Session, account_id: str, user_key: str, kind: str, cents: int, now: datetime) -> Transfer:
    t = Transfer(user_key=user_key, account_id=account_id, kind=kind, usd_cents=cents, status="completed",
                 created_at=now, completes_at=now, completed_at=now)
    session.add(t)
    session.flush()
    return t


def _short(session: Session, user_key: str, diff: dict[str, Any], now: datetime) -> None:
    """The wallet became short: automatic trading pauses (unless already paused) and the owner is told."""
    from ..trading import controls  # (controls imports approvals and the router, which import this package)

    user = session.get(User, user_key)
    coins = ", ".join(c for c, d in diff.items() if (d.get("usd") or 0) < 0)
    if user is not None and not user.paused:
        controls.pause_everything(session, user, now, "wallet_short", detail=SHORT)
    log.warning("reconcile: a wallet is short (%s)", coins)
    gate.alert(session, user_key, kind="real_wallet_short", now=now,
               title="Your wallet on Base holds less than Osprey's books", body=f"{coins}: {SHORT}",
               dedupe_key=f"real-wallet-short:{user_key}:{iso(now)}")


def _amount(units: int, coin: RealCoin) -> str:
    text = f"{Decimal(units) / 10**coin.decimals:,.8f}".rstrip("0").rstrip(".")
    return f"{text} {coin.coin}"


def _money(cents: int) -> str:
    return f"${cents / 100:,.2f}"
