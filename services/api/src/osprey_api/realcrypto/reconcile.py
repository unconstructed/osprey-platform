"""Reconciliation: the owner's wallet on Base against Osprey's books, run by the swap worker every 5 minutes for each
real wallet (on or off: the server still reads balances while crypto is off, so the books stay true). Nothing is
signed or sent here.

- It runs only while the wallet is quiet: no swap on its way, and none ended in the last 10 minutes (time for a
  lagging RPC node to catch up with a receipt already booked). Then the chain is read at one block (USDC, WETH,
  cbBTC and ETH) and each coin is compared with the books: every pool's cash (USDC) or coins, together.
- A difference worth less than $0.05 is left alone (the books are rounded so they never show more than the chain).
- More on chain: coins or USDC came in from outside Osprey. They go to the free pool as a completed deposit (a
  transfers row, so net cash in, and the loss limits with it, count it) and Activity says "Received on Base". Coins
  from outside have no purchase price in Osprey (rules' take profit and trailing stop leave them alone).
- Less on chain: they left the wallet outside Osprey ("Sent from Base", a completed withdrawal), taken from the free
  pool. What the free pool can't cover is a shortfall: the wallet is "short", every real trade is refused
  (risk: wallet_short), automatic trading pauses (Pause everything, reason wallet_short) and the owner is told once.
  It reads "ok" again once the coins are back.
- A swap the worker ended because it couldn't find which transaction used its nonce is looked for again here for a
  day (by its hashes, then by the wallet's logs: from the wallet, with the calldata in the sign log); if it ran after
  all it is booked then. One found at a nonce other than the one Osprey pinned is booked too, and turns real money
  for crypto off. Until it is found or the day is over, differences are shown but nothing is booked (it would be
  booked twice).
- Little ETH for network fees: one inbox note a day.
The result is kept on real_wallets (balances, ETH, status ok | drift | short, the differences) for GET /real-money.
"""

import logging
import math
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from .. import accounts, ledger
from ..config import get_settings
from ..models import RealSignLog, RealSwap, RealWallet, Transfer, User, iso
from ..money import value_cents_of
from ..prices import get_prices
from . import book, gate, swaps
from . import calldata as cd
from .chain import Chain, ChainError, Receipt
from .coins import CASH, RealCoin, by_coin, watched

log = logging.getLogger(__name__)
EVERY = timedelta(minutes=5)
QUIET = timedelta(minutes=10)
LOOK_FOR = timedelta(hours=24)  # how long a swap whose transaction wasn't found is looked for again
TOLERANCE_CENTS = 5
ELSEWHERE = ("A swap Osprey had stopped ran on Base later, at another transaction number than the one Osprey set. It "
             "was booked. That shouldn't happen, so real money for crypto was turned off.")
NOT_FOUND = "not found"  # the start of the worker's 'resolved' detail when it gave up on a swap's nonce
FOUND_LATE = "found later by reconciliation"
SHORT = ("Your wallet on Base holds less than Osprey's books, even after taking what left it from your free cash. "
         "Automatic trading is paused and no real swap is made until the coins are back. Nothing was sold.")


def due(row: RealWallet, now: datetime) -> bool:
    return bool(row.address) and (row.reconciled_at is None or now - row.reconciled_at >= EVERY)


def busy(session: Session, user_key: str, now: datetime, recent: bool = True) -> bool:
    """A swap is on its way, or (`recent`) one ended in the last 10 minutes."""
    on_way = RealSwap.status.in_(swaps.ACTIVE)
    return session.scalars(select(RealSwap.id).where(RealSwap.user_key == user_key, or_(
        on_way, RealSwap.done_at > now - QUIET) if recent else on_way).limit(1)).first() is not None


def run(session: Session, chain: Chain, user_key: str, now: datetime) -> str | None:
    """Reconciles one wallet. Returns its status (ok | drift | short), or None when it was skipped (busy, no wallet,
    or the chain couldn't be read: tried again next time). Commits."""
    row = session.get(RealWallet, user_key, populate_existing=True)
    if row is None or not row.address or busy(session, user_key, now):
        return None
    address = row.address
    try:
        unfound, booked = _look_again(session, chain, user_key, address, now)
        read = watched(row.balances, _booked_coins(session, user_key, now))
        snap = chain.snapshot(address, [c.address for c in read])
    except ChainError as e:  # never the user key in logs: it carries the owner's DID
        log.warning("reconcile of the owner's wallet: chain read failed (%s)", e.code)
        return None
    acc = accounts.current_account(session, user_key, now)
    with accounts.account_lock(acc.id):
        row = session.get(RealWallet, user_key, populate_existing=True)
        if row is None or busy(session, user_key, now, recent=not booked):  # booked here: read after it
            session.commit()
            return None
        on_chain = {c.coin: snap.balances.get(cd.address(c.address), 0) for c in read}
        was = row.reconcile_status
        status, diff = _compare(session, acc.id, user_key, on_chain, now, book_it=not unfound)
        if unfound and status == "ok" and diff:
            status = "drift"
        row.balances = {c: str(units) for c, units in on_chain.items()}
        row.eth_wei, row.reconciled_at, row.reconcile_status, row.diff = str(snap.eth_wei), now, status, diff
        if status == "short" and was != "short":
            _short(session, user_key, diff, now)
        _gas(session, user_key, snap.eth_wei, now)
        session.commit()
    return status


def _booked_coins(session: Session, user_key: str, now: datetime) -> set[str]:
    """The coins Osprey's books hold (any open pool, units above 0) for the real account."""
    acc = accounts.current_account(session, user_key, now)
    return {coin for p in accounts.open_pools(session, acc.id)
            for coin, q in accounts.holdings(session, p.id).items() if q > 0}


def _compare(session: Session, account_id: str, user_key: str, on_chain: dict[str, int], now: datetime,
             book_it: bool) -> tuple[str, dict[str, Any]]:
    """Each coin's chain balance against the books; what came in or left outside Osprey is booked (when `book_it`).
    Returns the status and what still differs ({coin: {chain, books, usd}}). Hold the account lock."""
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
        left = gap
        if book_it:
            left = gap - (_received(session, account_id, user_key, coin, gap, price, now) if gap > 0 else
                          -_sent(session, account_id, user_key, coin, -gap, price, now))
        if left == 0 or _cents(abs(left), coin, price) < TOLERANCE_CENTS:
            continue
        diff[coin.coin] = {"chain": str(on_chain[coin.coin]), "books": str(on_chain[coin.coin] - left),
                           "usd": round(_cents(abs(left), coin, price) / 100 * (1 if left > 0 else -1), 2)}
        if left < 0 and book_it:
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
    t = _transfer(session, account_id, user_key, "deposit", value, now)
    amount = _amount(booked, coin)
    what = "your free cash" if coin.coin == CASH else "your free coins. Coins from outside Osprey have no purchase " \
                                                       "price here, so rules that sell at a profit leave them alone"
    ledger.add_entry(session, user_key=user_key, account_id=account_id, kind="chain_in", now=now,
                     title="Received on Base", ref_id=t.id, amount_cents=value,
                     detail=f"{amount} came into your wallet from outside Osprey (worth {_money(value)} now). It's in "
                            f"{what}.")
    accounts.snapshot(session, account_id, now)
    return booked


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
    log.warning("reconcile: the owner's wallet is short (%s)", coins)
    gate.alert(session, user_key, kind="real_wallet_short", now=now,
               title="Your wallet on Base holds less than Osprey's books", body=f"{coins}: {SHORT}",
               dedupe_key=f"real-wallet-short:{user_key}:{iso(now)}")


def _gas(session: Session, user_key: str, eth_wei: int, now: datetime) -> None:
    """Little ETH for network fees: one inbox note a day."""
    reserve = Decimal(str(get_settings().real_money_crypto_min_gas_eth)) * 10**18
    if eth_wei < reserve:
        gate.alert(session, user_key, kind="real_gas_low", now=now, title="Your wallet is low on ETH for network fees",
                   body=f"It holds {Decimal(eth_wei) / 10**18:.6f} ETH; swaps need at least "
                        f"{reserve / 10**18:.4f} ETH. Send a little ETH on Base to your wallet. Until then no real "
                        "swap is made.", dedupe_key=f"real-gas-low:{user_key}:{now.date()}")


# --- a swap whose transaction wasn't found ---

def _look_again(session: Session, chain: Chain, user_key: str, wallet: str, now: datetime) -> tuple[bool, bool]:
    """Looks again for the transactions of swaps the worker ended without finding which transaction used their
    nonce (in the last day). One found mined is booked now. Returns whether any is still not found, and whether any
    was booked."""
    unfound = booked = False
    for swap, gave_up in _given_up(session, user_key, now):
        rows = list(session.scalars(select(RealSignLog).where(
            RealSignLog.swap_id == swap.id, RealSignLog.nonce == gave_up.nonce, RealSignLog.outcome == "requested")
            .order_by(RealSignLog.seq)))
        found = _find(session, chain, swap, wallet, rows, gave_up.nonce)
        if found is None:
            unfound = True
            continue
        row, receipt, pinned = found
        _book_late(session, swap, wallet, row, receipt, now)
        if not pinned:  # it ran beside whatever used its nonce: Privy didn't keep the nonce Osprey set
            log.warning("reconcile: swap %s ran at a nonce other than the one pinned", swap.id)
            with accounts.account_lock(swap.account_id):
                gate.turn_off(session, user_key, swap.account_id, now, ELSEWHERE)
                session.commit()
        booked = True
    return unfound, booked


def _given_up(session: Session, user_key: str, now: datetime) -> list[tuple[RealSwap, RealSignLog]]:
    out = []
    for gave_up in session.scalars(select(RealSignLog).where(
            RealSignLog.user_key == user_key, RealSignLog.outcome == "resolved", RealSignLog.tx_hash.is_(None),
            RealSignLog.at > now - LOOK_FOR).order_by(RealSignLog.seq)):
        if not (gave_up.detail or "").startswith(NOT_FOUND):
            continue
        later = session.scalars(select(RealSignLog.seq).where(
            RealSignLog.swap_id == gave_up.swap_id, RealSignLog.nonce == gave_up.nonce,
            RealSignLog.outcome == "resolved", RealSignLog.tx_hash.is_not(None),
            RealSignLog.seq > gave_up.seq).limit(1)).first()
        swap = session.get(RealSwap, gave_up.swap_id)
        if later is None and swap is not None:
            out.append((swap, gave_up))
    return out


def _find(session: Session, chain: Chain, swap: RealSwap, wallet: str, rows: list[RealSignLog],
          nonce: int) -> tuple[RealSignLog, Receipt, bool] | None:
    """One of the swap's transactions that ran, and whether it ran at the nonce Osprey pinned."""
    for row in rows:
        for h in session.scalars(select(RealSignLog.tx_hash).where(
                RealSignLog.idempotency_key == row.idempotency_key, RealSignLog.tx_hash.is_not(None))):
            if h and (r := chain.receipt(h)) is not None:
                if (info := chain.transaction(h)) is None:
                    continue  # the node doesn't show it yet: looked for again next run
                return row, r, info.nonce == nonce
    by_data = {row.data_sha256: row for row in rows}
    coin = book.coin_of(swap)
    start = int((swap.quote or {}).get("block") or 0)
    for h in dict.fromkeys(lg.tx_hash for lg in chain.logs_from(wallet, start, tokens=[
            book.cash_coin().address, coin.address])):
        info = chain.transaction(h)
        if (info is not None and cd.same(info.sender, wallet) and info.data_sha256 in by_data
                and (r := chain.receipt(h)) is not None):
            return by_data[info.data_sha256], r, info.nonce == nonce
    return None


def _book_late(session: Session, swap: RealSwap, wallet: str, row: RealSignLog, r: Receipt, now: datetime) -> None:
    """A transaction of a swap that had ended ran after all: a swap step is booked now; an approve or a revert only
    adds its network fee to the swap."""
    with accounts.account_lock(swap.account_id):
        session.refresh(swap)
        log.warning("reconcile: swap %s's transaction ran after it had ended; booking it now", swap.id)
        swap.gas_wei = str(int(swap.gas_wei or "0") + r.fee_wei)
        session.add(RealSignLog(at=now, user_key=row.user_key, swap_id=row.swap_id, leg=row.leg, step=row.step,
                                attempt=row.attempt, nonce=row.nonce, chain_id=row.chain_id, to=row.to,
                                selector=row.selector, data_sha256=row.data_sha256, value=row.value,
                                idempotency_key=row.idempotency_key, outcome="resolved", tx_hash=r.tx_hash,
                                detail=f"{FOUND_LATE}: {'mined' if r.ok else 'reverted'}"))
        if r.ok and row.step == "swap":
            coin, cash = book.coin_of(swap), book.cash_coin()
            sell, buy = (cash, coin) if swap.side == "buy" else (coin, cash)
            res = r.swap(wallet, sell.address, buy.address)
            fill = book.book_leg(session, swap, sold=res.sold, bought=res.bought, tx_hash=r.tx_hash,
                                 gas_wei=r.fee_wei, now=now, extra_fee_cents=int((swap.quote or {}).get("feeCents",
                                                                                                         "0")))
            if fill is not None:
                book.booked_late(session, swap, now)
        session.commit()


def _amount(units: int, coin: RealCoin) -> str:
    text = f"{Decimal(units) / 10**coin.decimals:,.8f}".rstrip("0").rstrip(".")
    return f"{text} {coin.coin}"


def _money(cents: int) -> str:
    return f"${cents / 100:,.2f}"
