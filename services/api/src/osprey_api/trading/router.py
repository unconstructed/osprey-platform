"""submit(): the one way any trade happens (spec section 6). Idempotent, risk-checked, ledgered, then committed."""

import logging
from dataclasses import replace
from datetime import datetime
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .. import accounts, ledger
from ..models import Account, Approval, Fill, RealSwap, TradeIntentRecord
from ..money import FillError, qty, value_cents_of
from ..prices import OFFLINE, get_prices
from ..realcrypto import book as real_book
from ..realcrypto import swaps as real_swaps
from . import approvals, catchup, risk
from .execute import execute_fill
from .intent import Status, SubmitResult, TradeIntent

log = logging.getLogger(__name__)
CHECK_FAILED = "Something went wrong while checking this trade, so nothing was traded."


def submit(session: Session, intent: TradeIntent, now: datetime) -> SubmitResult:
    """Checks and then fills (now/auto) or queues (approve) one trade. Commits the session before returning. On the
    owner's real book (realcrypto/) a trade in now or auto mode is a swap on Base: it is queued for the worker
    ("sending") and booked from its receipt, never filled here.

    A repeat of the same signal for the same pool, or the same (source, source_id, decision_key), returns the
    first result with duplicate=True and changes nothing.
    """
    acc = session.get(Account, intent.account_id)
    if acc is None:
        raise ValueError(f"no account {intent.account_id}")
    key = intent.idempotency_key()
    with accounts.account_lock(acc.id):
        if key and (rec := session.get(TradeIntentRecord, key)) is not None:
            return _replay(session, rec)
        result = _decide(session, acc, intent, now)
        if key:
            session.add(TradeIntentRecord(
                key=key, account_id=acc.id, created_at=now, status=result.status, code=result.code,
                reason=result.reason, fill_id=result.fill.id if result.fill else None,
                approval_id=result.approval.id if result.approval else None))
        try:
            session.commit()
        except IntegrityError:  # the same key was recorded at the same moment elsewhere
            session.rollback()
            rec = session.get(TradeIntentRecord, key) if key else None
            if rec is None:
                raise
            return _replay(session, rec)
    return result


def _replay(session: Session, rec: TradeIntentRecord) -> SubmitResult:
    fill = session.get(Fill, rec.fill_id) if rec.fill_id else None
    appr = session.get(Approval, rec.approval_id) if rec.approval_id else None
    swap = session.scalars(select(RealSwap).where(RealSwap.intent_key == rec.key)).first()
    return SubmitResult(rec.status, fill, appr, rec.reason, rec.code, duplicate=True,  # type: ignore[arg-type]
                        swap=swap)


def _decide(session: Session, acc: Account, intent: TradeIntent, now: datetime) -> SubmitResult:
    if acc.status != "open":
        return not_traded(session, acc.user_key, intent, now, "blocked", "account_closed", "This account is closed.")
    price = get_prices().price(intent.coin, now)
    if price is None:
        return not_traded(session, acc.user_key, intent, now, "blocked", "prices_offline", OFFLINE)
    real = accounts.is_real(acc.user_key)
    if real and intent.idempotency_key() is None:  # one swap per trade: a request without its key fails closed
        return not_traded(session, acc.user_key, intent, now, "blocked", "no_intent_key",
                          "This real-money trade came without its own key, so nothing was swapped.")
    if intent.sell_all:
        pool = accounts.get_pool(session, acc.id, intent.pool)
        held = accounts.holdings(session, pool.id).get(intent.coin, 0) if pool else 0
        if real:  # less what its sells on their way will sell
            held = max(held - real_swaps.sell_qty_e12(session, acc.id, intent.pool, intent.coin), 0)
        intent = replace(intent, usd_cents=int(value_cents_of(held, price)))  # less than a cent short: sells it all
    # A strategy's buy may count on the cash of its pot's sells still waiting for an OK, and on the real book of its
    # sells on their way to Base (each is booked from its receipt; the worker sends sells first).
    waiting = intent.pool != "free" and (intent.mode == "approve" or real)
    try:
        v = risk.check(session, intent, now, price, waiting_cash=waiting)
    except Exception:  # fail closed
        log.exception("risk check failed")
        return not_traded(session, acc.user_key, intent, now, "blocked", "check_failed", CHECK_FAILED)
    if v.status != "ok":
        return not_traded(session, acc.user_key, intent, now, v.status, v.code or v.status, v.reason or CHECK_FAILED,
                          inbox_key=v.inbox_key)
    if v.usd_cents is not None:
        intent = replace(intent, usd_cents=v.usd_cents, why=f"{intent.why} {v.note}" if v.note else intent.why)
    if intent.mode == "approve":
        a = approvals.create_approval(session, intent, now, acc.user_key)
        minutes = max(1, round((a.expires_at - now).total_seconds() / 60))
        ledger.add_entry(session, user_key=acc.user_key, account_id=acc.id, kind="approval_created", now=now,
                         title=f"Asked for your OK: {label(intent, lower=True)}", why=intent.why, ref_id=a.id,
                         detail=f"From {intent.source_name or intent.source}. It could be approved for "
                                f"{minutes} minutes.", amount_cents=intent.usd_cents)
        ledger.add_inbox(session, user_key=acc.user_key, kind="approval_waiting", now=now,
                         title="A trade is waiting for your OK", body=f"{label(intent)}. {intent.why}",
                         dedupe_key=ledger.approval_message_key(a.id))
        return SubmitResult("pending", approval=a)
    if real:
        return SubmitResult("sending", swap=real_book.accept(session, intent, now, price, acc.user_key))
    return fill_checked(session, intent, now, price, acc.user_key)


def fill_checked(session: Session, intent: TradeIntent, now: datetime, price: Decimal, user_key: str,
                 approval_id: str | None = None) -> SubmitResult:
    """Fills a trade that already passed its checks; writes the ledger, inbox (Auto) and a value snapshot.

    Does not commit. Hold accounts.account_lock(intent.account_id) and commit before releasing it.
    """
    try:
        fill = execute_fill(session, intent, price, now, user_key, approval_id)
    except FillError as e:
        return not_traded(session, user_key, intent, now, "blocked", e.code, e.message)
    done = f"{'Bought' if fill.side == 'buy' else 'Sold'} {money(fill.usd_cents)} of {fill.coin}"
    ledger.add_entry(session, user_key=user_key, account_id=intent.account_id, kind="trade", now=now, title=done,
                     detail=f"{fmt_qty(qty(fill.qty_e12))} {fill.coin} at {fmt_price(price)}, "
                            f"fee {money(fill.fee_cents)}.",
                     why=intent.why, fill_id=fill.id, amount_cents=fill.usd_cents)
    if intent.mode == "auto":
        ledger.add_inbox(session, user_key=user_key, kind="auto_fill", now=now, body=intent.why,
                         title=f"Auto-trade {'bought' if fill.side == 'buy' else 'sold'} {money(fill.usd_cents)} "
                               f"of {fill.coin}")
    accounts.snapshot(session, intent.account_id, now)
    return SubmitResult("filled", fill=fill)


def not_traded(session: Session, user_key: str, intent: TradeIntent, now: datetime, status: Status, code: str,
               reason: str, inbox_key: str | None = None) -> SubmitResult:
    """Records a blocked or dropped trade (ledger; inbox for blocked automatic trades, once per `inbox_key` if given).
    A retry stopped again for the same reason (intent.quiet_code) writes nothing new. A strategy's trade says when it
    catches up."""
    if code == intent.quiet_code:
        return SubmitResult(status, reason=reason, code=code)
    if intent.pool != "free" and code in catchup.LATER:
        reason = f"{reason} {catchup.LATER[code]}"
    title = f"{'Not traded' if status == 'blocked' else 'Skipped'}: {label(intent, lower=True)}"
    ledger.add_entry(session, user_key=user_key, account_id=intent.account_id, kind=status, now=now, title=title,
                     detail=reason, why=intent.why, amount_cents=intent.usd_cents)
    if status == "blocked" and intent.mode != "now":
        ledger.add_inbox(session, user_key=user_key, kind="blocked", now=now, title="A trade was not made",
                         body=f"{label(intent)}: {reason}", dedupe_key=inbox_key)
    return SubmitResult(status, reason=reason, code=code)


def label(intent: TradeIntent, lower: bool = False) -> str:
    verb = "buy" if intent.side == "buy" else "sell"
    return f"{verb if lower else verb.capitalize()} {money(intent.usd_cents)} of {intent.coin}"


def money(cents: int) -> str:
    return f"${cents / 100:,.2f}"


def fmt_qty(q: float) -> str:
    return f"{q:,.8f}".rstrip("0").rstrip(".")


def fmt_price(p: Decimal) -> str:
    return f"${p:,.2f}" if p >= 1 else f"${p:,.6f}".rstrip("0")
