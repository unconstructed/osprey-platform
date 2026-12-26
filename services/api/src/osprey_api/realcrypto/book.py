"""The real book's swaps, in the books: accepting one (a RealSwap, queued for the worker), booking what a receipt
says it did (a Fill per leg), and finishing one that confirmed, failed, expired, was cancelled or was a dry run.

Nothing moves in the books when a swap is accepted, only when its receipt is booked, and the rounding is
conservative: what was spent is rounded up and what came in rounded down, so the books never show more than the
chain. A swap that ends without being booked swapped nothing. A coin's one-time setup (its approval) costs a network
fee in USDC, booked on its own (book_setup).

A Fill counts the fee as paper trading does (money.compute_fill): a buy's dollars include it, a sell's are before it,
and the price is the one without it. CoW takes it out of what comes in, so nothing is ever paid on top.
"""

import logging
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import accounts, ledger
from ..models import (
    Approval,
    CatchUp,
    Fill,
    Pool,
    RealSwap,
    RecurringBuy,
    SignalReceived,
    Subscription,
    TradeIntentRecord,
    iso,
)
from ..money import DUST, QTY_SCALE, qty, qty_dec, usd, value_cents_of
from ..prices import get_prices
from ..trading.intent import TradeIntent
from . import swaps
from .coins import CASH, RealCoin, by_coin

log = logging.getLogger(__name__)
HAND_DEADLINE = timedelta(minutes=5)  # a hand swap (or an approved one) not sent by then expires
AUTO_DEADLINE = timedelta(minutes=10)  # rules, recurring buys and catch-ups; a strategy's signal has its own
BASESCAN = "https://basescan.org/tx/"
ENDED = {"confirmed", "failed", "expired", "cancelled", "dry_run"}


# --- units: token base units on chain, cents and 1e-12 coins in the books ---

def units_of_e12(qty_e12: int, decimals: int) -> int:
    """Coins in the books as the token's base units, rounded down (never more than the books hold)."""
    if decimals >= 12:
        return qty_e12 * 10 ** (decimals - 12)
    return qty_e12 // 10 ** (12 - decimals)


def e12_of_units(units: int, decimals: int, up: bool = False) -> int:
    """A token amount as 1e-12 coins: rounded down for what came in, up for what left."""
    if decimals <= 12:
        return units * 10 ** (12 - decimals)
    d = 10 ** (decimals - 12)
    return -(-units // d) if up else units // d


def cash_coin() -> RealCoin:
    c = by_coin(CASH)
    assert c is not None
    return c


def coin_of(swap: RealSwap) -> RealCoin:
    c = by_coin(swap.coin)
    assert c is not None
    return c


def usdc_units(cents: int) -> int:
    return cents * 10 ** (cash_coin().decimals - 2)


def cents_of_usdc(units: int, up: bool = False) -> int:
    d = 10 ** (cash_coin().decimals - 2)
    return -(-units // d) if up else units // d


# --- accepting ---

def accept(session: Session, intent: TradeIntent, now: datetime, price: Decimal, user_key: str,
           approval_id: str | None = None) -> RealSwap:
    """Queues a checked trade as a swap for the worker (risk.check passed on the real book). A sell is fixed in coins
    now: all the pool holds less its sells in flight for `sell_all` or when (almost) all of it is asked, otherwise
    the dollars at `price`. Does not commit; hold accounts.account_lock(intent.account_id)."""
    key = intent.idempotency_key()
    if key is None:
        raise ValueError("a real swap needs an intent key")
    qty_e12 = 0
    if intent.side == "sell":
        pool = accounts.get_pool(session, intent.account_id, intent.pool)
        held = accounts.holdings(session, pool.id).get(intent.coin, 0) if pool else 0
        free = max(held - swaps.sell_qty_e12(session, intent.account_id, intent.pool, intent.coin), 0)
        want = int((Decimal(intent.usd_cents) / 100 / price * QTY_SCALE).to_integral_value())
        all_of_it = intent.sell_all or (value_cents_of(free, price) - intent.usd_cents) / 100 < DUST
        qty_e12 = free if all_of_it else min(want, free)
    if approval_id is not None or intent.source == "manual":
        deadline = now + HAND_DEADLINE
    elif intent.source == "strategy" and intent.expires_at is not None:
        deadline = min(intent.expires_at, now + AUTO_DEADLINE) if intent.expires_at > now else now
    else:
        deadline = now + AUTO_DEADLINE
    swap = RealSwap(user_key=user_key, account_id=intent.account_id, pool_key=intent.pool, intent_key=key,
                    queue_no=swaps.next_queue_no(session, user_key), approval_id=approval_id,
                    signal_id=intent.signal_id, decision_key=intent.decision_key, source=intent.source,
                    source_id=intent.source_id, source_name=intent.source_name, mode=intent.mode, coin=intent.coin,
                    side=intent.side, usd_cents=intent.usd_cents, qty_e12=qty_e12, sell_all=intent.sell_all,
                    why=intent.why, price_at_decision=intent.price_at_decision, deadline=deadline, status="queued",
                    fill_ids=[], created_at=now, updated_at=now)
    session.add(swap)
    session.flush()
    return swap


def intent_of(swap: RealSwap, usd_cents: int) -> TradeIntent:
    """The trade again, for the worker's check right before a signing (`usd_cents`: what this step trades)."""
    return TradeIntent(account_id=swap.account_id, pool=swap.pool_key, coin=swap.coin, side=swap.side,  # type: ignore[arg-type]
                       usd_cents=usd_cents, source=swap.source, why=swap.why, mode=swap.mode,  # type: ignore[arg-type]
                       source_id=swap.source_id, source_name=swap.source_name, signal_id=swap.signal_id,
                       decision_key=swap.decision_key, price_at_decision=swap.price_at_decision)


# --- booking a receipt ---

def book_setup(session: Session, swap: RealSwap, coin: str, *, paid: int, tx_hash: str, now: datetime) -> None:
    """Books a coin's one-time approval for a swap: the USDC (`paid`, base units) its network fee took leaves the
    swap's pool. Does not commit; hold the account lock."""
    cents = cents_of_usdc(paid, up=True)
    if not cents:
        return
    pool = _pool(session, swap)
    _cover(session, swap, pool, cents)
    pool.cash_cents = max(pool.cash_cents - cents, 0)
    ledger.add_entry(session, user_key=swap.user_key, account_id=swap.account_id, kind="real_money", now=now,
                     title=f"Set up {coin} on Base", amount_cents=cents,
                     detail=f"Network fee {_money(cents)}, paid once for each coin. On Base: {BASESCAN}{tx_hash}")


def book_leg(session: Session, swap: RealSwap, *, sold: int, bought: int, tx_hash: str, now: datetime,
             fee_cents: int | None = None) -> Fill | None:
    """Books one leg from its receipt: `sold` and `bought` are the token amounts that left and came into the wallet,
    `fee_cents` what CoW took of it (None: it doesn't say). The pool's cash and coins move (rounded so the books
    never show more than the chain), a Fill, the ledger with the transaction on BaseScan, Auto's inbox note and a
    value snapshot. None when nothing moved. Does not commit; hold the account lock."""
    coin = coin_of(swap)
    pool = _pool(session, swap)
    held = accounts.holdings(session, pool.id).get(swap.coin, 0)
    if swap.side == "buy":
        usd_cents, qty_e12 = cents_of_usdc(sold, up=True), e12_of_units(bought, coin.decimals)
        if not usd_cents and not qty_e12:
            return None
        fee, left = min(fee_cents or 0, usd_cents), held + qty_e12
    else:
        qty_e12, got = e12_of_units(sold, coin.decimals, up=True), cents_of_usdc(bought)
        if not got and not qty_e12:
            return None
        fee = fee_cents or 0
        usd_cents = got + fee
        left = max(held - qty_e12, 0)
        if left and units_of_e12(left, coin.decimals) == 0:  # less than the token's smallest unit: none on chain
            left = 0
    fees = "fees included" if fee_cents is None else f"fee {_money(fee)}"
    return book_fill(session, swap, qty_e12=qty_e12, usd_cents=usd_cents, fee_cents=fee, left_e12=left, fees=fees,
                     where=f"Swapped on Base: {BASESCAN}{tx_hash}", now=now)


def book_fill(session: Session, swap: RealSwap, *, qty_e12: int, usd_cents: int, fee_cents: int, left_e12: int,
              fees: str, where: str, now: datetime) -> Fill:
    """Books what a trade did, on Base or at Coinbase: `qty_e12` coins for `usd_cents` (a buy's with the fee, a sell's
    before it), leaving the pool `left_e12` of the coin. Does not commit; hold the account lock."""
    pool = _pool(session, swap)
    if swap.side == "buy":
        worth = usd_cents - fee_cents
        _cover(session, swap, pool, usd_cents)
        pool.cash_cents = max(pool.cash_cents - usd_cents, 0)
        swap.spent_cents += usd_cents
        swap.got_e12 += qty_e12
    else:
        worth = usd_cents
        pool.cash_cents += usd_cents - fee_cents
        swap.got_e12 += (usd_cents - fee_cents) * 10**10
    accounts.set_holding(session, pool.id, swap.coin, left_e12)
    swap.done_e12 += qty_e12
    price = (Decimal(worth) / 100 / qty_dec(qty_e12) if qty_e12
             else get_prices().latest_prices().get(swap.coin, Decimal(0)))
    sub_id = None if swap.pool_key == "free" else swap.pool_key
    fill = Fill(user_key=swap.user_key, account_id=swap.account_id, pool_id=pool.id, pool_key=pool.key, at=now,
                coin=swap.coin, side=swap.side, qty_e12=qty_e12, price=price.quantize(Decimal("0.000001")),
                usd_cents=usd_cents, fee_cents=fee_cents, source=swap.source, source_id=swap.source_id, mode=swap.mode,
                signal_id=swap.signal_id, subscription_id=sub_id,
                rule_id=swap.source_id if swap.source == "rule" else None, approval_id=swap.approval_id,
                why=swap.why)
    session.add(fill)
    session.flush()
    swap.fill_ids = [*swap.fill_ids, fill.id]
    swap.updated_at = now
    did = f"{'Bought' if swap.side == 'buy' else 'Sold'} {_money(usd_cents)} of {swap.coin}"
    what = f"{_qty(qty(qty_e12))} {swap.coin} at {_price(price)}, {fees}."
    ledger.add_entry(session, user_key=swap.user_key, account_id=swap.account_id, kind="trade", now=now, title=did,
                     detail=f"{what} {where}", why=swap.why, fill_id=fill.id, amount_cents=usd_cents)
    if swap.mode == "auto":
        ledger.add_inbox(session, user_key=swap.user_key, kind="auto_fill", now=now,
                         title=f"Auto-trade {'bought' if swap.side == 'buy' else 'sold'} {_money(usd_cents)} of "
                               f"{swap.coin}", body=f"{what} {swap.why}".strip())
    accounts.snapshot(session, swap.account_id, now)
    return fill


def _pool(session: Session, swap: RealSwap) -> Pool:
    """The money a swap is made with: its own pool, or the free one when that is closed."""
    return accounts.get_pool(session, swap.account_id, swap.pool_key) or accounts.free_pool(session, swap.account_id)


def _cover(session: Session, swap: RealSwap, pool: Pool, usd_cents: int) -> None:
    """A swap took more cash than its pool has in the books (a sell's setup fee, from a pool with no cash; a buy only
    when money was moved meanwhile): the rest comes from the free pool, so the books never show more USDC than the
    chain. What the free pool can't cover stays a shortfall that reconciliation finds (it pauses and tells the
    person)."""
    short = usd_cents - pool.cash_cents
    if short <= 0:
        return
    free = accounts.free_pool(session, swap.account_id)
    take = min(short, free.cash_cents) if free.id != pool.id else 0
    if take:
        free.cash_cents -= take
        pool.cash_cents += take
    log.info("real swap %s took %s cents more than its pool's cash; %s of it from free cash", swap.id, short, take)


def confirm(session: Session, swap: RealSwap, now: datetime) -> None:
    """Every leg is booked: the swap is done, and so are its trade and approval. Does not commit."""
    swap.status, swap.code, swap.reason, swap.done_at, swap.updated_at = "confirmed", None, None, now, now
    swap.step = None  # tx_hash: the last swap's transaction, kept for the app
    first = swap.fill_ids[0] if swap.fill_ids else None
    _record(session, swap, "filled", None, None, first)
    _approval(session, swap, "approved", None, first, now)
    _owe(session, swap, None, now)
    _owe_recurring(session, swap, None, now)


# --- ending without (all of) it ---

def finish(session: Session, swap: RealSwap, status: str, code: str, reason: str, now: datetime,
           quiet: bool = False) -> None:
    """Ends a swap that won't go on ('failed', 'expired', 'cancelled' or 'dry_run'): nothing more is swapped. Its trade
    is blocked (or filled, for the legs booked before), a strategy's trade is owed where Demo would owe it
    (catch-up), and the ledger says why; an automatic trade's inbox too, unless `quiet` or a retry stopped again for
    the same reason. Does not commit; hold the account lock."""
    if status not in ENDED or status == "confirmed":
        raise ValueError(f"not an end: {status}")
    swap.status, swap.code, swap.reason, swap.done_at, swap.updated_at = status, code, reason, now, now
    swap.step = None  # tx_hash: the last swap's transaction, kept for the app
    first = swap.fill_ids[0] if swap.fill_ids else None
    _record(session, swap, "filled" if first else "blocked", code, reason, first)
    _approval(session, swap, "approved" if first else "failed", reason, first, now)
    if status == "dry_run":  # nothing owed, and nothing a catch-up owes is cleared
        ledger.add_entry(session, user_key=swap.user_key, account_id=swap.account_id, kind="real_money", now=now,
                         title=f"Dry run: would {label(swap, lower=True)}", detail=reason, why=swap.why,
                         amount_cents=swap.usd_cents)
        return
    if _owe(session, swap, code, now) or _owe_recurring(session, swap, code, now):
        return
    if code == "price_gap" and not first and _gap_said_today(session, swap, now):
        return  # a rule's swap of this coin already ended so today: said once (it tries again while the gap lasts)
    title = (f"Not finished: {label(swap, lower=True)}" if first else f"Not traded: {label(swap, lower=True)}")
    ledger.add_entry(session, user_key=swap.user_key, account_id=swap.account_id, kind="blocked", now=now,
                     title=title, detail=reason, why=swap.why, amount_cents=swap.usd_cents)
    if swap.mode != "now" and not quiet:
        ledger.add_inbox(session, user_key=swap.user_key, kind="blocked", now=now, title="A trade was not made",
                         body=f"{label(swap)}: {reason}")


def _gap_said_today(session: Session, swap: RealSwap, now: datetime) -> bool:
    """Another of this rule's swaps of this coin ended price_gap today (UTC), with nothing traded."""
    if swap.source != "rule" or swap.source_id is None:
        return False
    day = datetime.combine(now.date(), datetime.min.time(), now.tzinfo)
    return session.scalars(select(RealSwap.id).where(
        RealSwap.source == "rule", RealSwap.source_id == swap.source_id, RealSwap.coin == swap.coin,
        RealSwap.code == "price_gap", RealSwap.done_at >= day, RealSwap.id != swap.id).limit(1)).first() is not None


def cancel_queued(session: Session, user_key: str, now: datetime, code: str, reason: str) -> int:
    """Cancels a user's swaps not sent yet (nothing was swapped; a strategy's trade is owed); one already sent is
    still followed and booked. Returns how many. Does not commit; hold the account lock."""
    rows = session.scalars(select(RealSwap).where(RealSwap.user_key == user_key, RealSwap.status == swaps.QUEUED)
                           .order_by(RealSwap.queue_no).execution_options(populate_existing=True)).all()
    for swap in rows:
        finish(session, swap, "cancelled", code, reason, now, quiet=True)
    session.flush()
    return len(rows)


def cancel_queued_for(session: Session, user_key: str, *, source: str, source_id: str, now: datetime, code: str,
                      reason: str) -> int:
    """Cancels the swaps not sent yet of one strategy (source 'strategy', its subscription id), rule or recurring
    buy, when its mode, settings, coin or price change: they were decided under the old ones (a strategy's trade is
    owed when `code` is a cause catch-up waits for). Returns how many. Does not commit; hold the account lock."""
    rows = session.scalars(select(RealSwap).where(
        RealSwap.user_key == user_key, RealSwap.status == swaps.QUEUED, RealSwap.source == source,
        RealSwap.source_id == source_id).order_by(RealSwap.queue_no).execution_options(populate_existing=True)).all()
    for swap in rows:
        finish(session, swap, "cancelled", code, reason, now, quiet=True)
    session.flush()
    return len(rows)


def _record(session: Session, swap: RealSwap, status: str, code: str | None, reason: str | None,
            fill_id: str | None) -> None:
    rec = session.get(TradeIntentRecord, swap.intent_key)
    if rec is not None:
        rec.status, rec.code, rec.reason, rec.fill_id = status, code, reason, fill_id


def _approval(session: Session, swap: RealSwap, status: str, reason: str | None, fill_id: str | None,
              now: datetime) -> None:
    a = session.get(Approval, swap.approval_id) if swap.approval_id else None
    if a is None:
        return
    a.status, a.fill_id, a.decided_at = status, fill_id, a.decided_at or now
    if reason is not None:
        a.status_reason = reason
    ledger.close_approval_message(session, a.id, status)


def _owe(session: Session, swap: RealSwap, code: str | None, now: datetime) -> bool:
    """A strategy's swap: what became of it is noted for catch-up, as signals.act does for a trade (owed when `code`
    is a cause catch-up waits for or retries). True when it was a catch-up's retry stopped again for the same
    reason (it writes nothing new, as a retry in Demo)."""
    from ..trading import catchup  # (catchup imports the router, which imports this module)

    if swap.pool_key == "free" or swap.signal_id is None:
        return False
    sub = session.get(Subscription, swap.pool_key)
    sig = session.get(SignalReceived, swap.signal_id)
    if sub is None or sig is None or (sub.targets or {}).get(swap.coin, sig.target_share) != sig.target_share:
        return False  # an older decision's trade never replaces or clears what a newer one left owed
    retry = sig.id.startswith(catchup.TAGS["retry"] + "-")
    row = session.get(CatchUp, catchup.key_of(sub.id, swap.coin))
    repeat = retry and code is not None and row is not None and row.cause == code
    catchup.note(session, sub, swap.coin, sig.target_share, swap.why, code, now, retry)
    return repeat


def _owe_recurring(session: Session, swap: RealSwap, code: str | None, now: datetime) -> bool:
    """A recurring buy's swap: a run that ended without buying for a passing cause is kept to retry (its
    'recurring:<id>' row, as freepool/recurring.py keeps one); otherwise nothing is owed. True when it was a retry
    stopped again for the same reason (it writes nothing new)."""
    from ..trading.catchup import PASSING  # (catchup imports the router, which imports this module)

    if swap.source != "recurring" or not swap.source_id or not swap.decision_key:
        return False
    key = f"recurring:{swap.source_id}"
    row = session.get(CatchUp, key)
    rb = session.get(RecurringBuy, swap.source_id)
    if code not in PASSING or rb is None or rb.status != "active":
        if row is not None:
            session.delete(row)
        return False
    repeat = ":retry:" in swap.decision_key and row is not None and row.cause == code
    if row is None:
        since = datetime.fromisoformat(swap.decision_key.split(":retry:")[0].replace("Z", "+00:00"))
        row = CatchUp(key=key, user_key=swap.user_key, account_id=swap.account_id, recurring_id=rb.id, coin=rb.coin,
                      why=swap.why, since=since)
        session.add(row)
    row.cause, row.updated_at = code, now
    return repeat


# --- words and JSON ---

def label(swap: RealSwap, lower: bool = False) -> str:
    verb = "buy" if swap.side == "buy" else "sell"
    return f"{verb if lower else verb.capitalize()} {_money(swap.usd_cents)} of {swap.coin}"


def to_json(swap: RealSwap) -> dict[str, Any]:
    """A swap for the app: where it is (`step` while something is under way on Base: 'approve', a coin's one-time
    setup, or 'swap'), and what it did so far."""
    return {"id": swap.id, "coin": swap.coin, "side": swap.side, "usd": usd(swap.usd_cents),
            "qty": qty(swap.qty_e12) if swap.side == "sell" else None, "status": swap.status, "step": swap.step,
            "leg": swap.leg,
            "code": swap.code, "reason": swap.reason, "txHash": swap.tx_hash,
            "fillIds": list(swap.fill_ids), "createdAt": iso(swap.created_at), "doneAt": iso(swap.done_at)}


def _money(cents: int) -> str:
    return f"${cents / 100:,.2f}"


def _qty(q: float) -> str:
    return f"{q:,.8f}".rstrip("0").rstrip(".")


def _price(p: Decimal) -> str:
    return f"${p:,.2f}" if p >= 1 else f"${p:,.6f}".rstrip("0")
