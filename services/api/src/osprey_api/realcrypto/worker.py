"""The real-swap worker: the one sender of real swaps, run beside the scheduler (main.create_app's lifespan).

One worker in the whole system: on Postgres it holds an advisory lock for its life (a second process finds it taken
and runs none), and one process runs at most one thread. Each second tick(now) goes over the wallets with swaps on
their way: one swap per wallet at a time, first accepted first sent, hand and automatic alike.

- A queued swap past its deadline expires: nothing was swapped. Otherwise it starts.
- Before each signing, the chain is read (balances and allowances, at one block) and the trade is checked again under
  the account lock: risk.check at today's price (the switch, the kill switch, pause, the strategy, rule or recurring
  buy still on, permission, the caps), with a buy cut to the pool's cash and the wallet's USDC (never up) and a sell
  to the books and the chain. Then the step and a sign-log row are committed (write-ahead), and only then is Privy
  asked to sign.
- Setup, once for each coin: approving it to CoW's relayer. A coin's first buy does it (and USDC's, the first time),
  so a later sell, a stop-loss above all, never waits for one. The network fee comes out of the wallet's USDC and is
  booked from the pool's cash (book.book_setup).
- The swap is an order at CoW Protocol (cow.py): sell exactly this for at least Coinbase's price less
  REAL_MONEY_CRYPTO_MAX_GAP_PCT and the network fee, paid into this wallet, good for ORDER_FOR seconds. Privy signs
  it and Osprey posts it; until CoW has it, the same order is posted again.
- What became of it comes from the chain, never from CoW: the settlement contract is asked every 2 s for a minute,
  then every 10 s. Filled: booked from the receipt. Its time over and nothing filled: it never can be any more.
- A swap has one order at a time. Another is signed only once the last one is dead on the chain, so no swap runs
  twice, whatever gets lost on the way (Privy's answer, CoW's, a restart). An automatic swap nobody filled is ordered
  again at the price then, MAX_ORDERS in all; a hand swap ends and says so.
- A sell goes out in legs of at most the trade cap at today's price until it is all sold.
- Its time: a hand swap (or an approved one) is never signed after its deadline (5 minutes); an automatic one never
  more than 10 minutes after its own (room for a restart or a short outage between steps). So a turned-off switch or
  an outage never leaves a swap waiting to be signed days later, or blocks the wallet's queue.
- Privy's policy refusing a signing, or another coin leaving the wallet in a swap, turns real money for crypto off.
- Dry run (REAL_MONEY_CRYPTO_DRY_RUN=1): everything up to the order; nothing is signed or booked.
- A restart carries on from what is stored (status, step, quote, the sign log). Only an order's signature (until CoW
  has it) and the poll times are in memory: an order whose signature is lost just runs out.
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
from . import book, gate, health, reconcile, swaps
from . import calldata as cd
from .chain import Chain, ChainError, Receipt, Snapshot
from .coins import CHAIN_ID, RealCoin, by_coin
from .cow import Cow, CowError, Order, floor
from .privy import Privy, PrivyError
from .privy import from_settings as privy_from_settings

log = logging.getLogger(__name__)
LOCK_ID = 0x05_9AE7_C0DE  # the Postgres advisory lock the one worker holds
FAST_POLL, SLOW_POLL, FAST_FOR = timedelta(seconds=2), timedelta(seconds=10), timedelta(seconds=60)
APPROVE, SWAP = "approve", "swap"  # the steps: a coin's one-time approval, an order
ORDER_FOR = 90  # seconds an order is good for, by the chain's clock (CoW takes none under 60)
LAG = 20  # seconds past an order's end before it counts as dead: room for a node that is behind
MAX_ORDERS = 3  # orders for one leg of an automatic swap
MAX_SETUPS = 4  # approvals signed for one swap (a coin's and USDC's, each once more)
APPROVE_FOR = 300  # seconds an approval has to show on the chain
FEE_ROOM = 100_000  # USDC units (10 cents) the wallet must hold for an approval's network fee
FEE_WAIT = timedelta(seconds=10)  # how long a filled order waits for CoW to say its fee
RETRY_AFTER = timedelta(minutes=10)
STUCK_AFTER = timedelta(minutes=30)
HOLD = {"prices_offline": "live prices are offline", "chain_offline": "the Base network can't be reached"}
OFFLINE = ("signer_offline", "Privy can't sign right now, so nothing was swapped.")
NOT_SIGNED = {"policy_denied": ("policy_denied", "Privy's policy for Osprey's key refused this swap, so nothing was "
                                                 "sent. Real money for crypto was turned off."),
              "no_fee_money": ("gas_low", "The one-time setup this coin needs on Base takes a few cents of USDC for "
                                          "the network fee, which your wallet doesn't have, so nothing was swapped."),
              **dict.fromkeys(("unavailable", "timeout", "bad_answer", "bad_key", "not_found"), OFFLINE)}
REFUSED = {APPROVE: ("approve_failed", "Privy didn't take the one-time setup this coin needs on Base, so nothing was "
                                       "swapped."),
           SWAP: ("swap_failed", "Privy refused to sign this swap, so nothing was swapped.")}
POLICY_DENIED = "Privy's policy refused a swap Osprey's key signed. That shouldn't happen, so it was turned off."
FOREIGN = "A swap moved coins out of your wallet that it shouldn't have, so it was turned off."
LATE = "It wasn't sent in time, so nothing more was swapped."
NOBODY = ("price_gap", "Nobody on Base would trade it close enough to Coinbase's price just now, so nothing was "
                       "swapped.")
NOT_TAKEN = ("exchange_offline", "The exchange on Base didn't take the order in time, so nothing was swapped.")
NO_SETUP = ("approve_failed", "The one-time setup this coin needs on Base didn't go through, so nothing was swapped.")
STUCK = ("Osprey can't see on Base yet what became of this swap, after 30 minutes. It keeps checking; nothing else is "
         "sent meanwhile.")


@dataclass(frozen=True)
class Services:
    """What the worker talks to: Base mainnet, CoW Protocol and Privy (one of each per process)."""

    chain: Chain
    cow: Cow
    privy: Privy


@dataclass(frozen=True)
class Plan:
    """The next order (base units): sell `amount` of `sell` for at least `least` of `buy`, once each coin of `setup`
    is approved to CoW's relayer."""

    sell: RealCoin
    buy: RealCoin
    amount: int
    least: int
    setup: tuple[RealCoin, ...]


@dataclass(frozen=True)
class End:
    status: str  # failed | cancelled
    code: str
    reason: str


@dataclass
class Signed:
    """A signed order CoW doesn't have yet."""

    order: Order
    signature: str
    key: str  # its sign-log row's
    tries: int = 0


_services: Services | None = None
_polls: dict[str, datetime] = {}  # swap id -> the next look at the chain
_signed: dict[str, Signed] = {}  # swap id -> its order, until CoW has it
_seen: dict[str, int] = {}  # swap id -> the last block at which its step had not happened
_filled_at: dict[str, datetime] = {}  # swap id -> when its order was first seen filled (waiting for CoW's fee)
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
    return Services(Chain(s.base_mainnet_rpc_url), Cow(), privy_from_settings(s))


def reset() -> None:
    """Forgets what is kept in memory (as a restart does)."""
    for kept in (_polls, _signed, _seen, _filled_at):
        kept.clear()
    health.reset()
    reconcile.reset()


def _forget(swap_id: str) -> None:
    """A step is over: nothing in memory about it is needed any more."""
    for kept in (_polls, _signed, _seen, _filled_at):
        kept.pop(swap_id, None)


# --- the loop ---

def tick(now: datetime) -> None:
    """One pass over the wallets with swaps on their way: each one's oldest swap is moved on by a step. Then each real
    wallet is reconciled with the books when it is quiet (every 30 seconds while its app is open, else every 5
    minutes) and, while its switch is on, checked (hourly: health.py)."""
    svc = _services
    if svc is None:
        return
    session = db.new_session()
    try:
        keys = session.scalars(select(RealSwap.user_key).where(  # (Coinbase's orders: coinbase/worker.py)
            RealSwap.status.in_(swaps.ACTIVE), RealSwap.user_key.startswith(accounts.REAL_PREFIX)).distinct()).all()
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
        if working.step is None:
            _next(session, svc, working, now)  # between steps, orders or legs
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
            book.finish(session, swap, "expired", held or "swap_expired",
                        f"It couldn't be sent to Base in time{why}, so nothing was swapped.", now)
        session.commit()


# --- a signing ---

def _next(session: Session, svc: Services, swap: RealSwap, now: datetime) -> None:
    """The next signing of `swap` (queued, or between steps, orders or legs)."""
    wallet = session.get(RealWallet, swap.user_key, populate_existing=True)
    coin = by_coin(swap.coin)
    if wallet is None or not wallet.wallet_id or not wallet.address or coin is None:
        return _end(session, swap, End("failed", "no_wallet", "Your wallet on Base wasn't found, so nothing was "
                                                              "swapped."), now)
    wallet_id, address = wallet.wallet_id, wallet.address
    try:
        snap = svc.chain.snapshot(address, [book.cash_coin().address, coin.address])
    except ChainError as e:
        _log_error(e)
        return _hold(session, swap, "chain_offline", now)
    if swap.status == swaps.WORKING and _too_late(swap, now):  # never signed long after it was asked for
        return _end(session, swap, End("failed", "swap_expired", LATE), now)
    price = get_prices().price(swap.coin, now)
    if price is None:
        return _hold(session, swap, "prices_offline", now)
    tx = order = None
    with accounts.account_lock(swap.account_id):  # nothing is asked of anyone between this check and the write-ahead
        swap = _fresh(session, swap)
        if swap.status not in swaps.ACTIVE or swap.step is not None:
            return
        plan = _plan(session, swap, price, snap, now)
        if isinstance(plan, End):
            return _end(session, swap, plan, now)
        if get_settings().real_money_crypto_dry_run:
            first = f", once {' and '.join(c.coin for c in plan.setup)} {'is' if len(plan.setup) == 1 else 'are'} " \
                    "set up on Base (one time)" if plan.setup else ""
            book.finish(session, swap, "dry_run", "dry_run",
                        f"Osprey would sell {_amount(plan.amount, plan.sell)} for at least "
                        f"{_amount(plan.least, plan.buy)}{first}. Dry run: nothing was signed.", now)
            session.commit()
            return
        if plan.setup:
            token = plan.setup[0]
            tx = cd.approve_tx(token.address)
            key = _write_ahead(session, swap, APPROVE, now, {"token": token.coin, "block": snap.block}, to=tx.to,
                               selector="0x" + tx.data[:4].hex(), digest=hashlib.sha256(tx.data).hexdigest(),
                               amount=str(cd.UNLIMITED))
        else:
            order = Order(plan.sell, plan.buy, plan.amount, plan.least, address, snap.time + ORDER_FOR)
            key = _write_ahead(session, swap, SWAP, now, {
                "uid": order.uid(), "validTo": order.valid_to, "block": snap.block, "price": str(price),
                "sellAmount": str(order.sell_amount), "least": str(order.least)},
                to=cd.address(cd.SETTLEMENT), selector="eip712", digest=order.digest().hex())
    if tx is not None:
        _approve(session, svc, swap, wallet_id, tx, key, now)
    elif order is not None:
        _order(session, svc, swap, wallet_id, order, key, now)


def _plan(session: Session, swap: RealSwap, price: Decimal, snap: Snapshot, now: datetime) -> Plan | End:
    """The trade checked again (risk.check, this swap's own commitment left out) and fitted to the wallet. Hold the
    account lock."""
    coin, cash = book.coin_of(swap), book.cash_coin()
    leg = 0
    if swap.side == "buy":
        cents = swaps.buy_left_cents(swap)
    else:  # at most the trade cap, but never a rest worth under $1 left for a leg of its own
        leg = swaps.sell_left_e12(swap)
        cap = int(Decimal(gate.caps_cents()[0]) / 100 / price * QTY_SCALE)
        if value_cents_of(leg - cap, price) >= MIN_ORDER_CENTS:
            leg = cap
        cents = math.floor(value_cents_of(leg, price))
    v = risk.check(session, book.intent_of(swap, cents), now, price, skip_permission=swap.approval_id is not None,
                   real_swap=swap)
    if v.status != "ok":
        code, reason = v.code or "check_failed", v.reason or risk.CHECK_FAILED
        return End("cancelled" if code == "real_money_off" else "failed", code, reason)
    usdc = snap.balances[cd.address(cash.address)]
    if swap.side == "buy":
        cents = min(cents, v.usd_cents if v.usd_cents is not None else cents)  # never up
        sell, buy, amount = cash, coin, min(book.usdc_units(cents), usdc)
        if amount < book.usdc_units(MIN_ORDER_CENTS):
            return End("failed", "no_cash", "Your wallet's USDC on Base is less than this buy, so nothing was "
                                            "swapped.")
    else:
        sell, buy = coin, cash
        amount = min(book.units_of_e12(leg, coin.decimals), snap.balances[cd.address(coin.address)])
        if amount <= 0:
            return End("failed", "not_enough_coin", f"Your wallet on Base holds less {swap.coin} than Osprey's "
                                                    "books, so nothing was swapped.")
    least = floor(sell, buy, amount, price)
    if least <= 0:
        return End("failed", "too_small", "It's worth less than its network fee, so nothing was swapped.")
    # A buy sets up both coins, so selling it later never waits for an approval.
    setup = tuple(c for c in ((cash, coin) if swap.side == "buy" else (coin,))
                  if snap.allowances[cd.address(c.address)] < cd.ENOUGH)
    if setup and usdc < FEE_ROOM:
        return End("failed", "gas_low", f"Setting up {setup[0].coin} on Base (one time) needs about $0.10 of USDC in "
                                        "your wallet for the network fee, so nothing was swapped.")
    if setup and _signings(session, swap, APPROVE) >= MAX_SETUPS:
        return End("failed", *NO_SETUP)
    return Plan(sell, buy, amount, least, setup)


def _signings(session: Session, swap: RealSwap, step: str, leg: int | None = None) -> int:
    """How often this step was signed for this swap (or one leg of it)."""
    q = select(func.count()).select_from(RealSignLog).where(
        RealSignLog.swap_id == swap.id, RealSignLog.step == step, RealSignLog.outcome == "requested")
    return session.scalar(q if leg is None else q.where(RealSignLog.leg == leg)) or 0


def _write_ahead(session: Session, swap: RealSwap, step: str, now: datetime, quote: dict[str, Any], *, to: str,
                 selector: str, digest: str, amount: str | None = None) -> str:
    """Commits the step and a sign-log row before anything is signed. Returns the idempotency key."""
    swap.status, swap.step, swap.quote = swaps.WORKING, step, quote
    swap.attempt, swap.tx_hash = _signings(session, swap, step, swap.leg), None
    swap.sent_at, swap.updated_at, swap.code, swap.reason = now, now, None, None
    key = _key(swap)
    session.add(RealSignLog(at=now, user_key=swap.user_key, swap_id=swap.id, leg=swap.leg, step=step,
                            attempt=swap.attempt, nonce=0, chain_id=CHAIN_ID, to=to, selector=selector,
                            data_sha256=digest, value="0", amount=amount, idempotency_key=key, outcome="requested"))
    _forget(swap.id)
    session.commit()
    return key


def _approve(session: Session, svc: Services, swap: RealSwap, wallet_id: str, tx: cd.Tx, key: str,
             now: datetime) -> None:
    """Asks Privy to sign and send an approval (outside the lock). An unclear answer: the chain shows what came."""
    outcome = "sent"
    try:
        svc.privy.send_transaction(wallet_id, tx, key=key)
    except PrivyError as e:
        if not e.maybe_sent:
            return _not_signed(session, swap, key, e, now)
        outcome = "timeout"
    with accounts.account_lock(swap.account_id):
        _outcome(session, key, outcome, None, None, now)
        session.commit()


def _order(session: Session, svc: Services, swap: RealSwap, wallet_id: str, order: Order, key: str,
           now: datetime) -> None:
    """Asks Privy to sign an order (outside the lock) and posts it. Whatever goes wrong at Privy, there is no order
    then: its signature is known to nobody."""
    try:
        signature = svc.privy.sign_order(wallet_id, order.typed_data(), key=key)
    except PrivyError as e:
        return _not_signed(session, swap, key, e, now)
    _signed[swap.id] = Signed(order, signature, key)
    _post(session, svc, swap, now)


def _not_signed(session: Session, swap: RealSwap, key: str, e: PrivyError, now: datetime) -> None:
    with accounts.account_lock(swap.account_id):
        swap = _fresh(session, swap)
        _outcome(session, key, "denied" if e.code == "policy_denied" else "error", None, e.code, now)
        if e.code == "policy_denied":
            log.warning("real swap %s: Privy's policy refused it; turning real money for crypto off", swap.id)
            gate.turn_off(session, swap.user_key, swap.account_id, now, POLICY_DENIED)
        if swap.status == swaps.WORKING and swap.step is not None:
            code, reason = NOT_SIGNED.get(e.code, REFUSED[swap.step])
            book.finish(session, swap, "failed", code, reason, now)
        session.commit()


def _post(session: Session, svc: Services, swap: RealSwap, now: datetime) -> None:
    """Gives CoW a signed order it doesn't have yet. Not taken for now: posted again at the next look. Refused the
    first time: there is no order, so the swap ends. Refused after an unclear answer: the chain decides."""
    held = _signed.get(swap.id)
    if held is None:
        return
    held.tries += 1
    try:
        svc.cow.post(held.order, held.signature)
    except CowError as e:
        if not e.final:
            return
        del _signed[swap.id]
        if held.tries > 1:
            return
        with accounts.account_lock(swap.account_id):
            swap = _fresh(session, swap)
            _outcome(session, held.key, "error", None, "refused by CoW", now)
            if swap.status == swaps.WORKING and swap.step == SWAP:
                book.finish(session, swap, "failed", "order_refused", e.message, now)
            session.commit()
        return
    del _signed[swap.id]
    with accounts.account_lock(swap.account_id):
        swap = _fresh(session, swap)
        _outcome(session, held.key, "sent", None, None, now)
        if swap.status == swaps.WORKING and swap.step == SWAP:
            swap.quote = {**(swap.quote or {}), "accepted": True}
        session.commit()


# --- following a signing ---

def _follow(session: Session, svc: Services, swap: RealSwap, now: datetime) -> None:
    if not _due(swap, now):
        return
    wallet = session.get(RealWallet, swap.user_key, populate_existing=True)
    if wallet is None or not wallet.address:
        return
    try:
        over = (_follow_approval if swap.step == APPROVE else _follow_order)(session, svc, swap, wallet.address, now)
    except ChainError as e:
        _log_error(e)
        over = False
    if over:
        _forget(swap.id)
    elif swap.sent_at is not None and now - swap.sent_at >= STUCK_AFTER:
        _stuck(session, swap, now)


def _follow_approval(session: Session, svc: Services, swap: RealSwap, wallet: str, now: datetime) -> bool:
    """Whether an approval is over: the coin is approved (its fee booked, the swap goes on), or it never came."""
    quote = swap.quote or {}
    token, cash, block = by_coin(str(quote.get("token"))), book.cash_coin(), int(quote.get("block") or 0)
    assert token is not None
    late = swap.sent_at is not None and now - swap.sent_at >= timedelta(seconds=APPROVE_FOR)
    snap = svc.chain.snapshot(wallet, [token.address])
    if snap.allowances[cd.address(token.address)] < cd.ENOUGH:
        _seen[swap.id] = snap.block
        if not late:
            return False
        with accounts.account_lock(swap.account_id):
            swap = _fresh(session, swap)
            _outcome(session, _key(swap), "resolved", None, "not seen on Base", now)
            if swap.status == swaps.WORKING and swap.step == APPROVE:
                book.finish(session, swap, "failed", *NO_SETUP, now)
            session.commit()
        return True
    r = svc.chain.approval(token.address, wallet, _seen.get(swap.id, block) + 1,
                           min(snap.block, block + APPROVE_FOR))
    if r is None and not late:
        return False  # the node doesn't show the transaction yet
    with accounts.account_lock(swap.account_id):
        swap = _fresh(session, swap)
        if swap.status == swaps.WORKING and swap.step == APPROVE:
            _outcome(session, _key(swap), "resolved", r.tx_hash if r else None, "approved", now)
            if r is not None:
                book.book_setup(session, swap, token.coin, paid=max(-r.net(wallet, cash.address), 0),
                                tx_hash=r.tx_hash, now=now)
            swap.step, swap.quote, swap.attempt, swap.updated_at = None, None, 0, now
        session.commit()
    return True


def _follow_order(session: Session, svc: Services, swap: RealSwap, wallet: str, now: datetime) -> bool:
    """Whether an order is over: filled (booked), or its time has passed with nothing filled."""
    quote = swap.quote or {}
    uid, ends, block = str(quote["uid"]), int(quote["validTo"]), int(quote["block"])
    state = svc.chain.order(uid)
    filled = 0 < state.filled < cd.UNLIMITED  # (unlimited: cancelled on the chain)
    if not filled and state.time <= ends:
        _seen[swap.id] = state.block
        _post(session, svc, swap, now)
        return False
    # Filled, or over. The settlement's own log decides: its count of an order may be wiped once the order is over.
    r = svc.chain.fill(uid, wallet, _seen.get(swap.id, block) + 1, min(state.block, block + ORDER_FOR + LAG))
    if r is not None:
        return _filled(session, svc, swap, wallet, r, now)
    if filled or state.time <= ends + LAG:
        return False  # the node doesn't show it yet
    _unfilled(session, swap, now)
    return True


def _filled(session: Session, svc: Services, swap: RealSwap, wallet: str, r: Receipt, now: datetime) -> bool:
    """An order was filled in `r`: the leg is booked, and the swap is done or goes on to its next leg."""
    coin, cash = book.coin_of(swap), book.cash_coin()
    sell, buy = (cash, coin) if swap.side == "buy" else (coin, cash)
    fee = svc.cow.fee(str((swap.quote or {}).get("uid")))
    if fee is None and now - _filled_at.setdefault(swap.id, now) < FEE_WAIT:
        return False  # CoW says its fee a few seconds later
    price = get_prices().latest_prices().get(swap.coin, Decimal(0))
    did = r.swap(wallet, sell.address, buy.address)
    with accounts.account_lock(swap.account_id):
        swap = _fresh(session, swap)
        if swap.status != swaps.WORKING or swap.step != SWAP:
            return True
        _outcome(session, _key(swap), "resolved", r.tx_hash, "filled", now)
        fill = book.book_leg(session, swap, sold=did.sold, bought=did.bought, tx_hash=r.tx_hash, now=now,
                             fee_cents=None if fee is None else _cents(*fee, coin, price))
        if did.foreign_out:
            log.warning("real swap %s: other tokens left the wallet: %s", swap.id, sorted(did.foreign_out))
            gate.turn_off(session, swap.user_key, swap.account_id, now, FOREIGN)
        # the last swap's transaction stays shown; the next leg's signing clears it
        swap.step, swap.quote, swap.tx_hash, swap.attempt, swap.updated_at = None, None, r.tx_hash, 0, now
        if fill is None:
            book.finish(session, swap, "failed", "swap_failed", "The swap on Base moved nothing, so nothing was "
                                                                "swapped.", now)
        elif swap.side == "buy" or not _sell_left(session, swap, coin):
            book.confirm(session, swap, now)
        else:
            swap.leg += 1  # the next leg: checked and signed again
        session.commit()
    return True


def _unfilled(session: Session, swap: RealSwap, now: datetime) -> None:
    """An order's time is over and nothing was filled, so nothing of it can happen any more: an automatic swap is
    ordered again at the price now, a hand swap ends."""
    with accounts.account_lock(swap.account_id):
        swap = _fresh(session, swap)
        if swap.status == swaps.WORKING and swap.step == SWAP:
            _outcome(session, _key(swap), "resolved", None, "not filled", now)
            code, reason = NOBODY if (swap.quote or {}).get("accepted") else NOT_TAKEN
            if _by_hand(swap) or swap.attempt + 1 >= MAX_ORDERS:
                book.finish(session, swap, "failed", code, reason, now)
            else:
                swap.step, swap.quote, swap.updated_at = None, None, now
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
        if swap.status == swaps.WORKING and swap.step is None and (
                _too_late(swap, now) or now - (swap.sent_at or swap.created_at) >= STUCK_AFTER):
            book.finish(session, swap, "failed", code,
                        f"It couldn't go on in time ({HOLD[code]}), so nothing more was swapped.", now)
        elif swap.code != code and swap.status == swaps.QUEUED:
            swap.code = code
        session.commit()


def _end(session: Session, swap: RealSwap, end: End, now: datetime) -> None:
    """Ends a swap with nothing in flight (queued, or between steps, orders or legs) that won't be signed."""
    with accounts.account_lock(swap.account_id):
        swap = _fresh(session, swap)
        if swap.status in swaps.ACTIVE and swap.step is None:
            book.finish(session, swap, end.status, end.code, end.reason, now)
        session.commit()


def _by_hand(swap: RealSwap) -> bool:
    return swap.approval_id is not None or swap.source == "manual"


def _too_late(swap: RealSwap, now: datetime) -> bool:
    """Past the time a swap may still be signed: a hand swap's (or an approved one's) deadline; an automatic one's
    deadline plus RETRY_AFTER (room for a restart or a short outage between steps or legs)."""
    return now > swap.deadline + (timedelta(0) if _by_hand(swap) else RETRY_AFTER)


def _stuck(session: Session, swap: RealSwap, now: datetime) -> None:
    """30 minutes since a signing and the chain doesn't say what came of it: the person is told once."""
    with accounts.account_lock(swap.account_id):
        swap = _fresh(session, swap)
        if swap.status == swaps.WORKING and swap.step is not None and swap.code != "stuck":
            log.warning("real swap %s: stuck", swap.id)
            swap.code, swap.reason, swap.updated_at = "stuck", STUCK, now
            gate.alert(session, swap.user_key, kind="real_swap_stuck", now=now,
                       title="A real-money swap has no answer from Base", body=f"{book.label(swap)}. {STUCK}",
                       dedupe_key=f"real-swap-stuck:{_key(swap)}")
        session.commit()


# --- small helpers ---

def _cents(amount: int, token: str, coin: RealCoin, price: Decimal) -> int:
    """`amount` of `token` (the cash, or the swap's coin at `price`) in cents, rounded up."""
    cash = book.cash_coin()
    c, each = (cash, Decimal(1)) if cd.same(token, cash.address) else (coin, price)
    return math.ceil(Decimal(amount) / 10**c.decimals * each * 100)


def _amount(units: int, coin: RealCoin) -> str:
    text_ = f"{Decimal(units) / 10**coin.decimals:,.8f}".rstrip("0").rstrip(".")
    return f"{text_} {coin.coin}"


def _key(swap: RealSwap) -> str:
    """The idempotency key of a swap's step in flight (and of its sign-log rows)."""
    return f"{swap.id}:{swap.leg}:{swap.step}:{swap.attempt}"


def _fresh(session: Session, swap: RealSwap) -> RealSwap:
    found = session.get(RealSwap, swap.id, populate_existing=True)
    assert found is not None
    return found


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
    """The chain is asked every 2 s for the first minute after a signing, then every 10 s."""
    nxt = _polls.get(swap.id)
    if nxt is not None and now < nxt:
        return False
    since = now - (swap.sent_at or now)
    _polls[swap.id] = now + (FAST_POLL if since < FAST_FOR else SLOW_POLL)
    return True


def _log_error(e: Exception) -> None:
    """Never the error's own words when it may hold a URL (an RPC URL holds its key)."""
    if isinstance(e, ChainError | PrivyError | cd.Refused):
        log.warning("real swap worker: %s %s", type(e).__name__, e.code)
    elif isinstance(e, CowError | httpx.HTTPError):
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
