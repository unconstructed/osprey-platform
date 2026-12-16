"""The real-swap worker: the one sender of real swaps, run beside the scheduler (main.create_app's lifespan).

One worker in the whole system: on Postgres it holds an advisory lock for its life (a second process finds it taken
and runs none), and one process runs at most one thread. Each second tick(now) goes over the wallets with swaps on
their way: one swap per wallet at a time, first accepted first sent, hand and automatic alike.

- A queued swap past its deadline expires: nothing was swapped. Otherwise it starts.
- Before each signing (an approve, only when the allowance is short, then the swap itself), the chain is read
  (balances, ETH, nonces) and the trade is checked again under the account lock: risk.check at today's price (the
  switch, the kill switch, pause, the strategy, rule or recurring buy still on, permission, the caps), with a buy cut
  to the pool's cash and the wallet's USDC (never up) and a sell to the books and the chain. For the swap a fresh 0x
  quote is fetched and fully validated (zeroex.validate). Then the step, its pinned nonce n and a sign-log row are
  committed (write-ahead), and only then is Privy asked to sign.
- The receipt is polled every 2 s for a minute, then every 10 s, and booked (book.py). A sell goes out in legs of at
  most the trade cap at today's price (and 90% of the policy's per-approve limit) until it is all sold.
- Every mined transaction is read back before it is booked: from the wallet, at the nonce Osprey pinned, with the
  calldata in the sign log. One that doesn't match turns real money for crypto off. A match doesn't prove that Privy
  keeps a pinned nonce (Osprey pins the nonce Privy would pick anyway), so nothing relies on that.
- A step is signed once. An unknown outcome (Privy may have sent it) is never signed again: once the chain's nonce
  is past n, the transaction at n is found by its hash, or by the wallet's logs matched to the sign log's calldata
  hashes, and booked; if none of this swap's is found there, it ends as swap_unknown. While nothing is pending and
  the nonce stays at n for 10 minutes, it ends as swap_unknown too (below).
- Its time: a hand swap (or an approved one) is never signed after its deadline (5 minutes); an automatic one never
  more than 10 minutes after its own (room for a restart or a short outage between steps). Past it, a swap between
  steps or legs ends (the legs booked stay), and one whose nonce n is still unused with nothing pending ends as
  swap_unknown: never signed again, and reconciliation looks for its transactions for a day and books one if it runs
  (at another nonce than n it also turns crypto off; if Privy keeps the nonce, any later transaction at n runs
  instead of it, never beside it). Nothing retries a swap_unknown until then. So a turned-off switch or an outage
  never leaves a swap waiting to be signed days later, or blocks the wallet's queue.
- Approvals are counted: before an approve is signed, what Osprey's key approved of that token (USDC or any coin) in
  the last 24 hours (every attempt, from the sign log) plus this one must stay under 95% of that token's day limit in
  the policy. Otherwise a buy ends (real_day_cap) and a sell leg waits. This is Osprey's own per-token day cap: it
  holds whatever Privy's grouped 24-hour sum does.
- 30 minutes with a transaction pending at n: the swap is stuck. The owner is told once, and that wallet's queue
  waits (it may still run).
- Privy's policy refusing a swap, or another coin leaving the wallet in a swap, turns real money for crypto off.
- Dry run (REAL_MONEY_CRYPTO_DRY_RUN=1): everything up to the validated quote; nothing is signed or booked.
- A restart carries on from what is stored (status, step, nonce, the sign log); only poll times are in memory.
"""

import hashlib
import logging
import math
import threading
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Any

import httpx
from sqlalchemy import Connection, func, select, text
from sqlalchemy.orm import Session

from .. import accounts, db
from ..clock import Clock
from ..config import Settings, get_settings
from ..models import RealSignLog, RealSwap, RealWallet
from ..money import MIN_ORDER_CENTS, QTY_SCALE, value_cents_of
from ..prices import get_prices
from ..trading import risk
from . import book, gate, health, policy, reconcile, swaps
from . import calldata as cd
from .chain import Chain, ChainError, Receipt, Snapshot
from .coins import CHAIN_ID, RealCoin, by_coin
from .privy import Privy, PrivyError
from .privy import from_settings as privy_from_settings
from .zeroex import Want, ZeroEx, ZeroExError, validate

log = logging.getLogger(__name__)
LOCK_ID = 0x05_9AE7_C0DE  # the Postgres advisory lock the one worker holds
FAST_POLL, SLOW_POLL, FAST_FOR = timedelta(seconds=2), timedelta(seconds=10), timedelta(seconds=60)
RETRY_AFTER = timedelta(minutes=10)  # an unknown outcome, nothing pending at n this long: it ends as swap_unknown
NOT_FOUND_AFTER = timedelta(minutes=5)  # n used, none of this swap's found there this long: it ends, never resent
STUCK_AFTER = timedelta(minutes=30)
MAX_ATTEMPTS = 3  # signings of one step of one leg
POLICY_TTL = timedelta(hours=1)
LEG_SHARE = (9, 10)  # a sell leg is at most 90% of the policy's per-approve limit
DAY_SHARE = (19, 20)  # an approve keeps the token's 24-hour approvals under 95% of the policy's day limit
APPROVED_WINDOW = timedelta(hours=24, minutes=10)  # Privy's 24 hours, with room for the clocks to differ
HOLD = {"prices_offline": "live prices are offline",
        "chain_offline": "the Base network can't be reached",
        "signer_offline": "Privy can't be reached",
        "wallet_busy": "another transaction of your wallet is still waiting on Base",
        "settler_paused": "0x has paused its Settler",
        "policy_day": "Osprey's Privy policy allows no more of this coin in 24 hours"}
OWED_AS = {"wallet_busy": "swap_expired", "settler_paused": "swap_expired",
           "policy_day": "swap_expired"}  # the catch-up code of an expiry
NOT_SENT = {"policy_denied": ("policy_denied", "Privy's policy for Osprey's key refused this swap, so nothing was "
                                               "sent. Real money for crypto was turned off."),
            "unavailable": ("signer_offline", "Privy can't sign right now, so nothing was swapped."),
            "bad_key": ("signer_offline", "Osprey's key can't sign right now, so nothing was swapped."),
            "not_found": ("signer_offline", "Privy doesn't find your wallet right now, so nothing was swapped.")}
REFUSED_SEND = ("swap_failed", "Privy refused to send this swap, so nothing was swapped.")
REVERTED = "The swap was undone on Base (it reverted), so nothing was swapped."
POLICY_DENIED = "Privy's policy refused a swap Osprey's key signed. That shouldn't happen, so it was turned off."
FOREIGN = "A swap moved coins out of your wallet that it shouldn't have, so it was turned off."
UNKNOWN = ("It's not certain whether this swap went through: Privy gave no clear answer and Base doesn't show it. "
           "It isn't sent again. Osprey keeps looking for it for a day and records it if it shows up.")
LATE = "It wasn't sent in time, so nothing more was swapped."
STUCK = ("This swap has been waiting on Base for 30 minutes. Osprey keeps checking; nothing else is sent "
         "meanwhile.")
NONCE_MISMATCH = ("A swap on Base wasn't the transaction Osprey's key signed (its nonce, sender or data differ). That "
                  "shouldn't happen, so it was turned off.")


@dataclass(frozen=True)
class Services:
    """What the worker talks to: Base mainnet, 0x and Privy (one of each per process)."""

    chain: Chain
    zx: ZeroEx
    privy: Privy


@dataclass(frozen=True)
class Plan:
    """The next signing: approve `amount` of `sell` to AllowanceHolder, or swap `amount` of `sell` for `buy`."""

    step: str
    sell: RealCoin
    buy: RealCoin
    amount: int  # base units of `sell`
    price: Decimal


@dataclass(frozen=True)
class End:
    status: str  # failed | cancelled
    code: str
    reason: str


@dataclass(frozen=True)
class Wait:
    code: str  # a HOLD cause: tried again next tick


_services: Services | None = None
_polls: dict[str, datetime] = {}  # swap id -> the next receipt poll
_limits: tuple[datetime, dict[str, policy.Limit]] | None = None
_stop = threading.Event()
_thread: threading.Thread | None = None
_lock_conn: Connection | None = None
_start_guard = threading.Lock()


def set_services(services: Services | None) -> None:
    """Set by main.create_app when real money for crypto is configured (fakes in tests). None: nothing is sent."""
    global _services
    _services = services
    reset()


def from_settings(s: Settings) -> Services:
    """The clients, from the server's settings. Nothing is asked of anyone until a swap is sent."""
    return Services(Chain(s.base_mainnet_rpc_url), ZeroEx(s.zerox_api_key), privy_from_settings(s))


def reset() -> None:
    """Forgets what is kept in memory (as a restart does)."""
    global _limits
    _polls.clear()
    _limits = None
    health.reset()


# --- the loop ---

def tick(now: datetime) -> None:
    """One pass over the wallets with swaps on their way: each one's oldest swap is moved on by a step. Then each real
    wallet is reconciled with the books when it is quiet (every 5 minutes) and, while its switch is on, checked
    (hourly: health.py)."""
    svc = _services
    if svc is None:
        return
    session = db.new_session()
    try:
        keys = session.scalars(select(RealSwap.user_key).where(RealSwap.status.in_(swaps.ACTIVE)).distinct()).all()
        for key in sorted(keys):
            try:
                _wallet(session, svc, key, now)
            except Exception as e:  # one wallet failing must not stop the others; it is tried again next tick
                session.rollback()
                _log_error(e)
        for row in session.scalars(select(RealWallet).order_by(RealWallet.user_key)
                                   .execution_options(populate_existing=True)).all():
            try:
                _upkeep(session, svc, row, now)
            except Exception as e:
                session.rollback()
                _log_error(e)
    finally:
        session.close()


def _upkeep(session: Session, svc: Services, row: RealWallet, now: datetime) -> None:
    key = row.user_key
    if health.due(row, now):
        health.run(session, svc.privy, svc.chain, key, now)
    row = session.get(RealWallet, key, populate_existing=True) or row
    if reconcile.due(row, now):
        reconcile.run(session, svc.chain, key, now)


def _wallet(session: Session, svc: Services, user_key: str, now: datetime) -> None:
    q = select(RealSwap).where(RealSwap.user_key == user_key).order_by(RealSwap.queue_no)
    for late in session.scalars(q.where(RealSwap.status == swaps.QUEUED, RealSwap.deadline <= now)).all():
        _expire(session, late, now)  # past its deadline, even while another swap holds the queue
    working = session.scalars(q.where(RealSwap.status == swaps.WORKING).limit(1)).first()
    if working is not None:
        if working.nonce is None:
            _next(session, svc, working, now)  # between steps or legs
        else:
            _follow(session, svc, working, now)
        return
    queued = session.scalars(q.where(RealSwap.status == swaps.QUEUED).limit(1)).first()
    if queued is not None:
        _next(session, svc, queued, now)


def _expire(session: Session, swap: RealSwap, now: datetime) -> None:
    with accounts.account_lock(swap.account_id):
        swap = _fresh(session, swap)
        if swap.status == swaps.QUEUED:
            held = swap.code if swap.code in HOLD else None
            why = f" ({HOLD[held]})" if held else ""
            book.finish(session, swap, "expired", OWED_AS.get(held or "", held or "swap_expired"),
                        f"It couldn't be sent to Base in time{why}, so nothing was swapped.", now)
        session.commit()


# --- a signing ---

def _next(session: Session, svc: Services, swap: RealSwap, now: datetime) -> None:
    """The next signing of `swap` (queued, or between steps or legs). A step already signed is never signed again."""
    wallet = session.get(RealWallet, swap.user_key, populate_existing=True)
    coin = by_coin(swap.coin)
    if wallet is None or not wallet.wallet_id or not wallet.address or coin is None:
        return _end(session, swap, End("failed", "no_wallet", "Your wallet on Base wasn't found, so nothing was "
                                                              "swapped."), now)
    wallet_id, address = wallet.wallet_id, wallet.address
    try:
        snap = svc.chain.snapshot(address, [book.cash_coin().address, coin.address])
        latest, pending = svc.chain.nonces(address)
    except ChainError as e:
        return _hold(session, swap, "settler_paused" if e.code == "settler_paused" else "chain_offline", now)
    if latest != pending:
        return _hold(session, swap, "wallet_busy", now)
    if swap.status == swaps.WORKING and _too_late(swap, now):  # never signed long after it was asked for
        return _end(session, swap, End("failed", "swap_expired", LATE), now)
    price = get_prices().price(swap.coin, now)
    if price is None:
        return _hold(session, swap, "prices_offline", now)
    try:
        limits = _policy_limits(svc, now)
    except ChainError as e:
        return _hold(session, swap, "settler_paused" if e.code == "settler_paused" else "chain_offline", now)
    except PrivyError:
        return _hold(session, swap, "signer_offline", now)
    except PolicyChanged:
        return _end(session, swap, End("failed", "policy_changed", "Osprey's Privy policy doesn't match its caps and "
                                                                   "coins now, so nothing was swapped."), now)
    nonce = latest
    with accounts.account_lock(swap.account_id):
        if not _unchanged(session, swap):
            return
        plan = _plan(session, swap, price, snap, limits, now)
        if isinstance(plan, End):
            return _end(session, swap, plan, now)
    if isinstance(plan, Wait):
        return _hold(session, swap, plan.code, now)
    # A quote is fetched and fully checked before anything is signed, the approve too: a broken or hostile quote
    # stops the swap with nothing signed. The swap itself always signs a quote fetched right before it.
    want = (Want.buy_coin(coin, plan.amount, address, price, _slippage()) if swap.side == "buy" else
            Want.sell_coin(coin, plan.amount, address, price, _slippage()))
    try:
        checked = validate(svc.zx.quote(want), want, svc.chain.settlers())
    except ZeroExError as e:
        return _end(session, swap, End("failed", "quote_failed", f"{e.message} Nothing was swapped."), now)
    except cd.Refused as e:
        code = "price_gap" if e.code in ("price_gap", "min_out_low") else "quote_failed"
        log.warning("real swap %s: quote refused (%s)", swap.id, e.code)
        return _end(session, swap, End("failed", code, f"{e.message} Nothing was swapped."), now)
    except ChainError as e:
        return _hold(session, swap, "settler_paused" if e.code == "settler_paused" else "chain_offline", now)
    dry = get_settings().real_money_crypto_dry_run
    with accounts.account_lock(swap.account_id):
        if not _unchanged(session, swap):
            return
        again = _plan(session, swap, price, snap, limits, now)  # right before signing
        if isinstance(again, End):
            return _end(session, swap, again, now)
        if isinstance(again, Wait) or again.amount != plan.amount:
            return  # it changed since the quote: quoted again next tick
        if dry:
            book.finish(session, swap, "dry_run", "dry_run",
                        f"0x quoted {_amount(checked.buy_amount, want.buy)} for {_amount(plan.amount, plan.sell)} "
                        f"(at least {_amount(checked.min_out, want.buy)}), {checked.gap_pct:.2f}% from Coinbase's "
                        "price. Dry run: nothing was signed.", now)
            session.commit()
            return
        approved = None
        if again.step == "approve":  # only when the allowance is short: exactly what the swap sells
            tx = cd.approve_tx(plan.sell.address, plan.amount)
            cd.check_approve(tx, token=plan.sell.address, amount=plan.amount)
            quote, approved = {"amount": str(plan.amount)}, plan.amount
        else:
            tx = checked.tx
            quote = {"sellAmount": str(checked.sell_amount), "buyAmount": str(checked.buy_amount),
                     "minOut": str(checked.min_out), "settler": checked.settler, "gapPct": str(checked.gap_pct),
                     "feeCents": _fee_cents(checked.fee_amount, checked.fee_token, want, price)}
        key = _write_ahead(session, swap, again.step, tx, nonce, snap.block, now, quote, approved)
        if key is None:
            return
    _send(session, svc, swap, wallet_id, tx, key, nonce, now)


def _plan(session: Session, swap: RealSwap, price: Decimal, snap: Snapshot, limits: dict[str, policy.Limit],
          now: datetime) -> Plan | End | Wait:
    """The trade checked again (risk.check, this swap's own commitment left out) and fitted to the chain and the
    policy (its per-approve limit and, for an approve, its 24-hour sum). Hold the account lock."""
    coin, cash = by_coin(swap.coin), book.cash_coin()
    assert coin is not None
    trade_cap = gate.caps_cents()[0]
    if swap.side == "buy":
        cents = swaps.buy_left_cents(swap)
        leg = 0
    else:
        per_approve = limits[cd.address(coin.address)].per_approve * LEG_SHARE[0] // LEG_SHARE[1]
        cap = int(Decimal(trade_cap) / 100 / price * QTY_SCALE)
        leg = min(swaps.sell_left_e12(swap), cap, book.e12_of_units(per_approve, coin.decimals))
        cents = math.floor(value_cents_of(leg, price))
    v = risk.check(session, book.intent_of(swap, cents), now, price, skip_permission=swap.approval_id is not None,
                   real_swap=swap)
    if v.status != "ok":
        code, reason = v.code or "check_failed", v.reason or risk.CHECK_FAILED
        return End("cancelled" if code == "real_money_off" else "failed", code, reason)
    if snap.eth_wei < Decimal(str(get_settings().real_money_crypto_min_gas_eth)) * 10**18:
        return End("failed", "gas_low", "Your wallet has too little ETH for network fees, so nothing was swapped.")
    if swap.side == "buy":
        cents = min(cents, v.usd_cents if v.usd_cents is not None else cents)  # never up
        amount = min(book.usdc_units(cents), snap.balances.get(cd.address(cash.address), 0))
        if amount < book.usdc_units(MIN_ORDER_CENTS):
            return End("failed", "no_cash", "Your wallet's USDC on Base is less than this buy, so nothing was "
                                            "swapped.")
        if amount > limits[cd.address(cash.address)].per_approve:  # USDC: 1.1 x the trade cap
            return End("failed", "policy_changed", "This buy is over the limit of Osprey's Privy policy, so nothing "
                                                   "was swapped.")
        sell, buy = cash, coin
    else:
        amount = min(book.units_of_e12(leg, coin.decimals), snap.balances.get(cd.address(coin.address), 0))
        if amount <= 0:
            return End("failed", "not_enough_coin", f"Your wallet on Base holds less {swap.coin} than Osprey's "
                                                    "books, so nothing was swapped.")
        sell, buy = coin, cash
    step = "approve" if snap.allowances.get(cd.address(sell.address), 0) < amount else "swap"
    if step == "approve":  # Privy counts approvals over 24 hours: Osprey stops before its policy would
        lim = limits[cd.address(sell.address)]
        used = swaps.approved_units(session, swap.user_key, cd.address(sell.address), now - APPROVED_WINDOW)
        if used + amount > lim.per_day * DAY_SHARE[0] // DAY_SHARE[1]:
            log.warning("real swap %s: the policy's 24-hour limit for %s is nearly used", swap.id, sell.coin)
            if swap.side == "sell":
                return Wait("policy_day")
            return End("failed", "real_day_cap", "Osprey's Privy policy allows no more buys in these 24 hours, so "
                                                 "nothing was swapped.")
    return Plan(step, sell, buy, amount, price)


def _write_ahead(session: Session, swap: RealSwap, step: str, tx: cd.Tx, nonce: int, block: int, now: datetime,
                 quote: dict[str, str], approved: int | None = None) -> str | None:
    """Commits the step, its nonce and a sign-log row before anything is signed. Returns the idempotency key, or None
    when the step was already signed too often (a backstop: a step is signed once; the swap ends)."""
    attempt = session.scalar(select(func.count()).select_from(RealSignLog).where(
        RealSignLog.swap_id == swap.id, RealSignLog.leg == swap.leg, RealSignLog.step == step,
        RealSignLog.outcome == "requested")) or 0
    if attempt >= MAX_ATTEMPTS:
        _end(session, swap, End("failed", "swap_failed", f"This swap was tried {attempt} times without going "
                                                         "through, so it stopped. Nothing more was swapped."),
             now)
        return None
    key = f"{swap.id}:{swap.leg}:{step}:{attempt}"
    booked = (swap.quote or {}).get("bookedGasWei", swap.gas_wei)
    swap.status, swap.step, swap.attempt, swap.nonce, swap.tx_hash = swaps.WORKING, step, attempt, nonce, None
    swap.sent_at, swap.updated_at, swap.code, swap.reason = now, now, None, None
    swap.quote = {**quote, "block": block, "bookedGasWei": booked}
    session.add(RealSignLog(at=now, user_key=swap.user_key, swap_id=swap.id, leg=swap.leg, step=step,
                            attempt=attempt, nonce=nonce, chain_id=CHAIN_ID, to=cd.address(tx.to),
                            selector="0x" + tx.data[:4].hex(), data_sha256=hashlib.sha256(tx.data).hexdigest(),
                            value=str(tx.value), amount=None if approved is None else str(approved),
                            idempotency_key=key, outcome="requested"))
    session.commit()
    return key


def _send(session: Session, svc: Services, swap: RealSwap, wallet_id: str, tx: cd.Tx, key: str, nonce: int,
          now: datetime) -> None:
    """Asks Privy to sign and send (outside the lock), then records what came of it."""
    try:
        sent = svc.privy.send_transaction(wallet_id, tx, key=key, nonce=nonce)
    except PrivyError as e:
        return _not_sent(session, swap, key, e, now)
    except Exception as e:  # anything else: it may have gone, so the chain decides
        _log_error(e)
        with accounts.account_lock(swap.account_id):
            _outcome(session, key, "timeout", None, "no clear answer", now)
            session.commit()
        return
    with accounts.account_lock(swap.account_id):
        swap = _fresh(session, swap)
        _outcome(session, key, "sent", sent.tx_hash, None, now)
        if swap.status == swaps.WORKING and swap.nonce == nonce:
            swap.tx_hash, swap.updated_at = sent.tx_hash, now
        session.commit()


def _not_sent(session: Session, swap: RealSwap, key: str, e: PrivyError, now: datetime) -> None:
    with accounts.account_lock(swap.account_id):
        swap = _fresh(session, swap)
        _outcome(session, key, "denied" if e.code == "policy_denied" else "timeout" if e.maybe_sent else "error",
                 None, e.code, now)
        if e.code == "policy_denied":
            log.warning("real swap %s: Privy's policy refused it; turning real money for crypto off", swap.id)
            gate.turn_off(session, swap.user_key, swap.account_id, now, POLICY_DENIED)
        if not e.maybe_sent and swap.status == swaps.WORKING and _only_attempt(session, swap):
            code, reason = NOT_SENT.get(e.code, REFUSED_SEND)
            book.finish(session, swap, "failed", code, reason, now)  # nothing of it was sent at this nonce
        # else: an earlier attempt at this nonce may still run, or this one may have gone: the chain decides
        session.commit()


# --- following a signing ---

def _follow(session: Session, svc: Services, swap: RealSwap, now: datetime) -> None:
    if not _due(swap, now):
        return
    wallet = session.get(RealWallet, swap.user_key, populate_existing=True)
    if wallet is None or not wallet.address or swap.nonce is None:
        return
    try:
        if swap.tx_hash and (r := svc.chain.receipt(swap.tx_hash)) is not None:
            return _mined(session, svc, swap, wallet.address, r, _row_of_hash(session, swap, swap.tx_hash), now)
        latest, pending = svc.chain.nonces(wallet.address)
        if latest > swap.nonce:
            return _resolve(session, svc, swap, wallet.address, now)
    except ChainError as e:
        log.warning("real swap %s: chain read failed (%s)", swap.id, e.code)
        return _stuck(session, swap, now)
    if pending == latest == swap.nonce and swap.sent_at is not None and now - swap.sent_at >= RETRY_AFTER:
        # Nothing pending and n unused for 10 minutes after a signing with no clear outcome. It is never signed again
        # (Privy may still hold it, and nothing proves it would keep a second signing at n): it ends as unknown.
        return _give_up(session, swap, now, "no clear answer, nothing at its nonce after 10 minutes")
    _stuck(session, swap, now)


def _resolve(session: Session, svc: Services, swap: RealSwap, wallet: str, now: datetime) -> None:
    """The nonce n is used. Which transaction used it: one of this swap's (found by hash, or by the wallet's logs
    matched to the sign log's calldata hashes), or another (then none of this swap's at n can ever run). When none
    is found for NOT_FOUND_AFTER (time for a lagging provider to index it), the swap ends without signing again:
    if one of its transactions ran after all, reconciliation books it; it never runs twice."""
    rows = _rows_at(session, swap)
    for row in rows:
        for h in _hashes(session, row):
            if (r := svc.chain.receipt(h)) is not None:
                return _mined(session, svc, swap, wallet, r, row, now)
    by_data = {row.data_sha256: row for row in rows}
    coin = by_coin(swap.coin)
    assert coin is not None
    start = int((swap.quote or {}).get("block") or 0)
    for h in dict.fromkeys(lg.tx_hash for lg in svc.chain.logs_from(wallet, start, tokens=[
            book.cash_coin().address, coin.address])):
        info = svc.chain.transaction(h)
        if (info is not None and info.nonce == swap.nonce and cd.same(info.sender, wallet)
                and info.data_sha256 in by_data and (r := svc.chain.receipt(h)) is not None):
            return _mined(session, svc, swap, wallet, r, by_data[info.data_sha256], now)
    with accounts.account_lock(swap.account_id):
        swap = _fresh(session, swap)
        if swap.status != swaps.WORKING or swap.nonce is None:
            return
        quote = swap.quote or {}
        if "nonceUsedAt" not in quote:
            swap.quote = {**quote, "nonceUsedAt": now.isoformat()}
            session.commit()
            return
        if now - datetime.fromisoformat(quote["nonceUsedAt"]) < NOT_FOUND_AFTER:
            return
        log.warning("real swap %s: none of its transactions found at nonce %s; it ends, unknown", swap.id,
                    swap.nonce)
        if rows:
            _outcome(session, rows[-1].idempotency_key, "resolved", None, f"{reconcile.NOT_FOUND}: the nonce was "
                                                                          "used by another transaction", now)
        book.finish(session, swap, "failed", "swap_unknown", UNKNOWN, now)
        session.commit()


def _mined(session: Session, svc: Services, swap: RealSwap, wallet: str, r: Receipt, row: RealSignLog | None,
           now: datetime) -> None:
    """A transaction of this swap's is in a block: an approve lets the swap step go next; a swap is booked. It is
    read back first: one that isn't what Osprey's key signed at the pinned nonce is still booked (it ran), and turns
    real money for crypto off."""
    coin = by_coin(swap.coin)
    assert coin is not None
    cash = book.cash_coin()
    info = svc.chain.transaction(r.tx_hash)
    if info is None:
        return  # the node doesn't show it yet: read again next tick
    pinned = (row is not None and info.nonce == swap.nonce == row.nonce and cd.same(info.sender, wallet)
              and info.data_sha256 == row.data_sha256)
    with accounts.account_lock(swap.account_id):
        swap = _fresh(session, swap)
        if swap.status != swaps.WORKING:
            return
        _polls.pop(swap.id, None)
        if not pinned:
            log.warning("real swap %s: the mined transaction isn't the one signed at nonce %s", swap.id, swap.nonce)
            gate.turn_off(session, swap.user_key, swap.account_id, now, NONCE_MISMATCH)
        swap.gas_wei = str(int(swap.gas_wei or "0") + r.fee_wei)
        step = row.step if row is not None else swap.step
        if row is not None:
            _outcome(session, row.idempotency_key, "resolved", r.tx_hash, "mined" if r.ok else "reverted", now)
        if not r.ok:
            book.finish(session, swap, "failed", "swap_failed", REVERTED, now)
            session.commit()
            return
        if step == "approve":
            swap.step, swap.nonce, swap.tx_hash, swap.attempt, swap.updated_at = None, None, None, 0, now
            session.commit()
            return
        sell, buy = (cash, coin) if swap.side == "buy" else (coin, cash)
        res = r.swap(wallet, sell.address, buy.address)
        quote = swap.quote or {}
        fill = book.book_leg(session, swap, sold=res.sold, bought=res.bought, tx_hash=r.tx_hash,
                             gas_wei=int(swap.gas_wei) - int(quote.get("bookedGasWei", "0")), now=now,
                             extra_fee_cents=int(quote.get("feeCents", "0")))
        swap.quote = {**quote, "bookedGasWei": swap.gas_wei}
        if res.sold != int(quote.get("sellAmount", res.sold)):
            log.warning("real swap %s: sold %s, not the %s quoted", swap.id, res.sold, quote.get("sellAmount"))
        if res.foreign_out:
            log.warning("real swap %s: other tokens left the wallet: %s", swap.id, sorted(res.foreign_out))
            gate.turn_off(session, swap.user_key, swap.account_id, now, FOREIGN)
        # the last swap transaction stays shown; the next leg's signing clears it
        swap.step, swap.nonce, swap.tx_hash, swap.attempt, swap.updated_at = None, None, r.tx_hash, 0, now
        if fill is None:
            book.finish(session, swap, "failed", "swap_failed", "The swap on Base moved nothing, so nothing was "
                                                                "swapped.", now)
        elif swap.side == "buy" or not _sell_left(session, swap, coin):
            book.confirm(session, swap, now)
        else:
            swap.leg += 1  # the next leg: checked, quoted and signed again
        session.commit()


def _sell_left(session: Session, swap: RealSwap, coin: RealCoin) -> bool:
    """Whether a sell still has coins to sell, in its pool and as at least one unit on chain."""
    left = swaps.sell_left_e12(swap)
    pool = accounts.get_pool(session, swap.account_id, swap.pool_key) or accounts.free_pool(session, swap.account_id)
    held = accounts.holdings(session, pool.id).get(swap.coin, 0)
    return book.units_of_e12(min(left, held), coin.decimals) > 0


# --- waiting, ending, stuck ---

def _hold(session: Session, swap: RealSwap, code: str, now: datetime) -> None:
    """Can't sign now (`code`, a passing cause): tried again next tick. A queued swap keeps the cause for its expiry;
    a swap between steps that can't go on in its time (or 30 minutes) ends with it."""
    with accounts.account_lock(swap.account_id):
        swap = _fresh(session, swap)
        if swap.status == swaps.WORKING and swap.nonce is None and (
                _too_late(swap, now) or now - (swap.sent_at or swap.created_at) >= STUCK_AFTER):
            book.finish(session, swap, "failed", OWED_AS.get(code, code),
                        f"It couldn't go on in time ({HOLD[code]}), so nothing more was swapped.", now)
        elif swap.code != code and swap.status == swaps.QUEUED:
            swap.code = code
        session.commit()


def _end(session: Session, swap: RealSwap, end: End, now: datetime) -> None:
    """Ends a swap with nothing in flight (queued, or between steps or legs) that won't be signed."""
    with accounts.account_lock(swap.account_id):
        swap = _fresh(session, swap)
        if swap.status in swaps.ACTIVE and swap.nonce is None:
            book.finish(session, swap, end.status, end.code, end.reason, now)
        session.commit()


def _give_up(session: Session, swap: RealSwap, now: datetime, detail: str) -> None:
    """Ends a swap whose nonce n is still unused with nothing pending, after a signing with no clear outcome: it is
    never signed again. A 'resolved: not found' row makes reconciliation look for its transactions at n for a day
    and book one that runs (a later transaction at n runs instead of it, never beside it). Its code, swap_unknown,
    is retried by nothing meanwhile. Commits."""
    with accounts.account_lock(swap.account_id):
        swap = _fresh(session, swap)
        if swap.status != swaps.WORKING or swap.nonce is None:
            return
        rows = _rows_at(session, swap)
        if rows:
            _outcome(session, rows[-1].idempotency_key, "resolved", None, f"{reconcile.NOT_FOUND}: {detail}", now)
        log.warning("real swap %s: ends at unused nonce %s, outcome unknown (%s)", swap.id, swap.nonce, detail)
        book.finish(session, swap, "failed", "swap_unknown", UNKNOWN, now)
        session.commit()


def _too_late(swap: RealSwap, now: datetime) -> bool:
    """Past the time a swap may still be signed: a hand swap's (or an approved one's) deadline; an automatic one's
    deadline plus RETRY_AFTER (room for a restart or a short outage between steps or legs)."""
    hand = swap.approval_id is not None or swap.source == "manual"
    return now > swap.deadline + (timedelta(0) if hand else RETRY_AFTER)


def _stuck(session: Session, swap: RealSwap, now: datetime) -> None:
    """30 minutes since its first signing at this nonce without an outcome (a transaction pending, or the chain not
    read): tell the owner once."""
    rows = _rows_at(session, swap)
    if not rows or swap.code == "stuck" or now - rows[0].at < STUCK_AFTER:
        return
    with accounts.account_lock(swap.account_id):
        swap = _fresh(session, swap)
        if swap.status == swaps.WORKING and swap.code != "stuck":
            log.warning("real swap %s: stuck at nonce %s", swap.id, swap.nonce)
            swap.code, swap.reason, swap.updated_at = "stuck", STUCK, now
            gate.alert(session, swap.user_key, kind="real_swap_stuck", now=now,
                       title="A real-money swap has no answer from Base", body=f"{book.label(swap)}. {STUCK}",
                       dedupe_key=f"real-swap-stuck:{swap.id}:{swap.nonce}")
        session.commit()


# --- small helpers ---

class PolicyChanged(Exception):
    pass


def _policy_limits(svc: Services, now: datetime) -> dict[str, policy.Limit]:
    """The per-approve limits of Osprey's Privy policy, by token address (read hourly). Refused when the policy isn't
    the one today's caps and coins make: Osprey then signs nothing."""
    global _limits
    if _limits is not None and now - _limits[0] < POLICY_TTL:
        return _limits[1]
    info = svc.privy.policy(get_settings().privy_policy_id)
    if policy.problems(info):
        raise PolicyChanged
    found = {cd.address(lim.address): lim for lim in policy.limits_of(info)}
    _limits = (now, found)
    return found


def _slippage() -> int:
    return int(get_settings().real_money_crypto_slippage_bps)


def _fee_cents(amount: int, token: str | None, want: Want, price: Decimal) -> str:
    """0x's own fee, if any, in cents (rounded up)."""
    if not amount or token is None:
        return "0"
    for c, usd_price in ((want.sell, want.sell_usd), (want.buy, want.buy_usd)):
        if cd.same(token, c.address):
            return str(math.ceil(Decimal(amount) / 10**c.decimals * usd_price * 100))
    return str(math.ceil(Decimal(amount) / 10**18 * price * 100))  # unknown token: counted as the coin, at worst


def _amount(units: int, coin: RealCoin) -> str:
    text_ = f"{Decimal(units) / 10**coin.decimals:,.8f}".rstrip("0").rstrip(".")
    return f"{text_} {coin.coin}"


def _fresh(session: Session, swap: RealSwap) -> RealSwap:
    found = session.get(RealSwap, swap.id, populate_existing=True)
    assert found is not None
    return found


def _unchanged(session: Session, swap: RealSwap) -> bool:
    """Re-read under the lock: still the swap to sign (queued, or working with nothing in flight)."""
    fresh = _fresh(session, swap)
    return fresh.status == swaps.QUEUED or (fresh.status == swaps.WORKING and fresh.nonce is None)


def _rows_at(session: Session, swap: RealSwap) -> list[RealSignLog]:
    """This swap's signings at its current nonce (every step and attempt), oldest first."""
    return list(session.scalars(select(RealSignLog).where(
        RealSignLog.swap_id == swap.id, RealSignLog.nonce == swap.nonce, RealSignLog.outcome == "requested")
        .order_by(RealSignLog.seq)))


def _only_attempt(session: Session, swap: RealSwap) -> bool:
    return len(_rows_at(session, swap)) == 1


def _hashes(session: Session, row: RealSignLog) -> list[str]:
    return [h for h in session.scalars(select(RealSignLog.tx_hash).where(
        RealSignLog.idempotency_key == row.idempotency_key, RealSignLog.tx_hash.is_not(None))) if h]


def _row_of_hash(session: Session, swap: RealSwap, tx_hash: str) -> RealSignLog | None:
    key = session.scalar(select(RealSignLog.idempotency_key).where(RealSignLog.swap_id == swap.id,
                                                                   RealSignLog.tx_hash == tx_hash).limit(1))
    return session.scalars(select(RealSignLog).where(RealSignLog.idempotency_key == key,
                                                     RealSignLog.outcome == "requested")).first() if key else None


def _outcome(session: Session, key: str, outcome: str, tx_hash: str | None, detail: str | None,
             now: datetime) -> None:
    """Appends what came of a signing to the sign log (a copy of its 'requested' row with the outcome)."""
    req = session.scalars(select(RealSignLog).where(RealSignLog.idempotency_key == key,
                                                    RealSignLog.outcome == "requested")).first()
    if req is None:
        return
    session.add(RealSignLog(at=now, user_key=req.user_key, swap_id=req.swap_id, leg=req.leg, step=req.step,
                            attempt=req.attempt, nonce=req.nonce, chain_id=req.chain_id, to=req.to,
                            selector=req.selector, data_sha256=req.data_sha256, value=req.value,
                            idempotency_key=key, outcome=outcome, tx_hash=tx_hash, detail=detail))


def _due(swap: RealSwap, now: datetime) -> bool:
    """Receipts are asked for every 2 s for the first minute after a signing, then every 10 s."""
    nxt = _polls.get(swap.id)
    if nxt is not None and now < nxt:
        return False
    since = now - (swap.sent_at or now)
    _polls[swap.id] = now + (FAST_POLL if since < FAST_FOR else SLOW_POLL)
    return True


def _log_error(e: Exception) -> None:
    """Never the error's own words when it may hold a URL (an RPC URL holds its key)."""
    if isinstance(e, ChainError | ZeroExError | PrivyError | cd.Refused):
        log.warning("real swap worker: %s %s", type(e).__name__, e.code)
    elif isinstance(e, httpx.HTTPError):
        log.warning("real swap worker: %s", type(e).__name__)
    else:
        log.exception("real swap worker failed")


# --- the thread ---

def start(clock: Clock) -> bool:
    """Starts the worker's thread when real money for crypto is set up and no other worker runs (on Postgres, the
    advisory lock). Returns whether it started."""
    global _thread, _lock_conn
    with _start_guard:
        if _services is None or _thread is not None:
            return False
        conn = _advisory_lock()
        if conn is False:
            log.warning("another real-swap worker runs; this one doesn't")
            return False
        _lock_conn = conn  # None off Postgres
        _stop.clear()

        def loop() -> None:
            while not _stop.is_set():
                try:
                    tick(clock.now())
                except Exception as e:
                    _log_error(e)
                _stop.wait(1.0)

        _thread = threading.Thread(target=loop, name="osprey-real-swaps", daemon=True)
        _thread.start()
        return True


def stop() -> None:
    """Stops the worker and lets the lock go."""
    global _thread, _lock_conn
    with _start_guard:
        _stop.set()
        if _thread is not None:
            _thread.join(timeout=15)
            _thread = None
        if _lock_conn is not None:
            try:
                _lock_conn.execute(text("select pg_advisory_unlock(:k)"), {"k": LOCK_ID})
            finally:
                _lock_conn.close()
                _lock_conn = None


def _advisory_lock() -> Any:
    """On Postgres: a connection holding the worker's advisory lock, or False when another process holds it. Other
    databases (SQLite in development and tests) have one process: None."""
    engine = db.get_engine()
    if engine.dialect.name != "postgresql":
        return None
    conn = engine.connect()
    if not conn.execute(text("select pg_try_advisory_lock(:k)"), {"k": LOCK_ID}).scalar():
        conn.close()
        return False
    return conn
