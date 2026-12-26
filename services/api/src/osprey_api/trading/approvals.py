"""Pending approvals (Approve mode): create, list, approve, skip, and the expiry job."""

from dataclasses import replace
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import accounts, ledger, scheduler, venue
from ..errors import bad_request, not_found
from ..models import Approval, Rule, RuleLot, SignalReceived
from ..money import MIN_ORDER_CENTS, value_cents_of
from ..prices import get_prices
from ..realcrypto import book as real_book
from . import catchup, risk, router, signals
from .intent import SubmitResult, TradeIntent

DEFAULT_MINUTES = 30  # rules and recurring buys; signals use their own expiresAt
EXPIRED = "This suggestion expired, so nothing was traded."
NOT_NEEDED = "Your strategy no longer needs this trade, so nothing was traded."
REPLACED = "The strategy made a newer decision for this coin, so this older trade was cancelled."
NO_CASH = ("There's no cash in the strategy's pot for this buy now (a sale it counted on wasn't made), so nothing "
           "was traded.")
DONE = {"approved": "You already approved this trade.", "skipped": "This trade was skipped.",
        "expired": EXPIRED, "failed": "This trade couldn't be made.",
        "sending": "You already approved this trade. It's being made now."}  # the real book (realcrypto/)


def _close_inbox(session: Session, a: Approval) -> None:
    ledger.close_approval_message(session, a.id, a.status)


def create_approval(session: Session, intent: TradeIntent, now: datetime, user_key: str) -> Approval:
    a = Approval(user_key=user_key, account_id=intent.account_id, pool_key=intent.pool, created_at=now,
                 expires_at=intent.expires_at or now + timedelta(minutes=DEFAULT_MINUTES), source=intent.source,
                 source_id=intent.source_id, source_name=intent.source_name, coin=intent.coin, side=intent.side,
                 usd_cents=intent.usd_cents, price_at_decision=intent.price_at_decision, why=intent.why,
                 signal_id=intent.signal_id, decision_key=intent.decision_key,
                 subscription_id=intent.subscription_id, rule_id=intent.rule_id)
    session.add(a)
    session.flush()
    return a


def list_approvals(session: Session, user_key: str, status: str | None = None, limit: int = 100) -> list[Approval]:
    """Newest first."""
    q = select(Approval).where(Approval.user_key == user_key)
    if status:
        q = q.where(Approval.status == status)
    return list(session.scalars(q.order_by(Approval.created_at.desc()).limit(limit)))


def cancel_pending(session: Session, user_key: str, now: datetime, reason: str,
                   subscription_id: str | None = None) -> list[Approval]:
    """Marks pending approvals (all, or one subscription's) skipped with `reason`. Returns them."""
    pending = list_approvals(session, user_key, "pending", limit=10_000)
    pending = [a for a in pending if subscription_id is None or a.subscription_id == subscription_id]
    for a in pending:
        a.status, a.decided_at, a.status_reason = "skipped", now, reason
        _close_inbox(session, a)
    return pending


def replace_older(session: Session, pool_key: str, coin: str, now: datetime, keep_signal_id: str | None = None) -> None:
    """A strategy's newer decision for `coin` cancels the sleeve's trade still waiting for an OK for that coin (owner
    decision, 2026-11-30): approving it would trade toward a target the strategy has dropped. One waiting trade per
    strategy and coin, the newest. Does not commit."""
    for a in list(session.scalars(select(Approval).where(Approval.pool_key == pool_key, Approval.coin == coin,
                                                         Approval.status == "pending"))):
        if keep_signal_id is not None and a.signal_id == keep_signal_id:
            continue
        a.status, a.decided_at, a.status_reason = "skipped", now, REPLACED
        _close_inbox(session, a)
        ledger.add_entry(session, user_key=a.user_key, account_id=a.account_id, kind="approval_skipped", now=now,
                         title=f"Replaced: {router.label(intent_from_approval(a), lower=True)}", why=a.why,
                         ref_id=a.id, amount_cents=a.usd_cents, detail=f"{REPLACED} Nothing was traded.")


def intent_from_approval(a: Approval) -> TradeIntent:
    """The trade to fill when the user approves (mode stays "approve")."""
    return TradeIntent(account_id=a.account_id, pool=a.pool_key, coin=a.coin, side=a.side,  # type: ignore[arg-type]
                       usd_cents=a.usd_cents, source=a.source, why=a.why, mode="approve",  # type: ignore[arg-type]
                       source_id=a.source_id, source_name=a.source_name, signal_id=a.signal_id,
                       decision_key=a.decision_key, price_at_decision=a.price_at_decision, expires_at=a.expires_at)


def _own_pending(session: Session, user_key: str, approval_id: str) -> Approval:
    a = session.get(Approval, approval_id, populate_existing=True)
    if a is None or a.user_key != user_key:
        raise not_found("We couldn't find that trade.")
    if a.status != "pending":
        said = a.status_reason if a.status == "skipped" and a.status_reason else None
        raise bad_request(f"already_{a.status}", said or DONE.get(a.status, "This trade was already handled."))
    return a


def approve(session: Session, user_key: str, approval_id: str, now: datetime) -> SubmitResult:
    """Re-runs every check but the permission at today's price, re-sizes signal trades (never above what was
    asked), then fills. Late approvals fail. The result carries the approval. Commits.

    On the owner's real book the approved trade is a swap on Base: it is queued for the worker and the approval is
    'sending' (the result carries the swap) until the swap is booked ('approved') or ends without it ('failed', and a
    strategy's trade is owed then)."""
    a = session.get(Approval, approval_id)
    if a is None or a.user_key != user_key:
        raise not_found("We couldn't find that trade.")
    with accounts.account_lock(a.account_id):
        a = _own_pending(session, user_key, approval_id)
        if now >= a.expires_at:
            _expire(session, a, now)
            session.commit()
            return SubmitResult("blocked", approval=a, code="expired", reason=EXPIRED)
        pool = accounts.get_pool(session, a.account_id, a.pool_key)
        if a.side == "buy" and a.pool_key != "free" and pool is not None and pool.cash_cents < a.usd_cents:
            sells = accounts.waiting_sells(session, a.account_id, a.pool_key)
            if sells:  # stays pending: its cash comes from them
                coins = sorted({s.coin for s in sells})
                what = coins[0] if len(coins) == 1 else f"{', '.join(coins[:-1])} and {coins[-1]}"
                raise bad_request("sell_first", f"Approve the sale of {what} first: this buy uses the cash it frees.")
        price = get_prices().price(a.coin, now)
        if price is None:  # stays pending: the user can try again
            raise bad_request("prices_offline", "Live prices are offline right now. Please try again in a minute.")
        real = accounts.is_real(user_key)
        asked = intent_from_approval(a)
        intent = replace(asked, usd_cents=_resized(session, a, price))
        if intent.usd_cents < MIN_ORDER_CENTS:  # recorded at the amount asked, not the $0 it shrank to
            broke = (a.side == "buy" and a.pool_key != "free" and pool is not None
                     and pool.cash_cents < MIN_ORDER_CENTS)
            res = router.not_traded(session, user_key, asked, now, "blocked", "no_cash" if broke else "not_needed",
                                    NO_CASH if broke else NOT_NEEDED)
        else:
            # The real book: a buy may count on the cash of the pot's sells already on their way to Base.
            v = risk.check(session, intent, now, price, skip_permission=True,
                           waiting_cash=real and a.pool_key != "free")
            if v.status != "ok":
                res = router.not_traded(session, user_key, intent, now, v.status, v.code or v.status,
                                        v.reason or risk.CHECK_FAILED)
            else:
                why = ("what it sells is worth at today's price" if a.pool_key == "free"
                       else "to match the strategy's target at today's price")
                notes = [] if intent.usd_cents == a.usd_cents else [
                    f"Re-sized from {router.money(a.usd_cents)} to {router.money(intent.usd_cents)}: {why}."]
                notes += [v.note] if v.note else []
                intent = replace(intent, usd_cents=v.usd_cents or intent.usd_cents,
                                 why=" ".join([intent.why, *notes]))
                if not real:
                    res = router.fill_checked(session, intent, now, price, user_key, approval_id=a.id)
                elif intent.idempotency_key() is None:  # one swap per trade: without its key it fails closed
                    res = router.not_traded(session, user_key, intent, now, "blocked", "no_intent_key",
                                            "This real-money trade came without its own key, so nothing was swapped.")
                else:
                    res = SubmitResult("sending", swap=real_book.accept(session, intent, now, price, user_key,
                                                                        approval_id=a.id))
        a.decided_at = now
        if res.status == "sending":
            a.status = "sending"
            ledger.add_entry(session, user_key=user_key, account_id=a.account_id, kind="approval_approved",
                             now=now, title=f"You approved: {router.label(intent, lower=True)}", why=intent.why,
                             ref_id=a.id, amount_cents=intent.usd_cents,
                             detail=f"From {a.source_name or a.source}. Being traded {venue.where(user_key)}.")
        elif res.status == "filled" and res.fill is not None:
            a.status, a.fill_id = "approved", res.fill.id
            was = "" if intent.usd_cents == a.usd_cents else f" You were asked about {router.money(a.usd_cents)}."
            ledger.add_entry(session, user_key=user_key, account_id=a.account_id, kind="approval_approved",
                             now=now, title=f"You approved: {router.label(intent, lower=True)}", why=intent.why,
                             ref_id=a.id, amount_cents=intent.usd_cents,
                             detail=f"From {a.source_name or a.source}.{was}")
        else:
            a.status, a.status_reason = "failed", res.reason
        catchup.note_approval(session, a, None if res.status in ("filled", "sending") else res.code, now)
        _close_inbox(session, a)
        session.commit()
    res.approval = a
    return res


def _resized(session: Session, a: Approval, price: Decimal) -> int:
    """A strategy's trade is re-sized to its signal's target share now, capped at the approved amount (a sell to
    zero sells everything). A rule's lot sell sells its coins at today's price. Other trades keep their amount."""
    if a.pool_key == "free" and a.side == "sell" and (q := _free_sell_qty(session, a)) is not None:
        return int(value_cents_of(q, price))
    sig = session.get(SignalReceived, a.signal_id) if a.signal_id and a.pool_key != "free" else None
    if sig is None:
        return a.usd_cents
    sized = signals.size_to_target(session, a.account_id, a.pool_key, a.coin, sig.target_share, price)
    if sized is None or sized[0] != a.side:
        return 0
    return sized[1] if a.side == "sell" and sig.target_share <= 0 else min(sized[1], a.usd_cents)


def _free_sell_qty(session: Session, a: Approval) -> int | None:
    """The coins (qty_e12) a free-pool sell sells: a rule's lots (what the free pool still holds of them), or all the
    free pool holds for a rule's sell of everything (a trailing stop: "all"). None for any other sell (it keeps its
    amount)."""
    held = accounts.holdings(session, accounts.free_pool(session, a.account_id).id).get(a.coin, 0)
    if a.source == "rule" and a.rule_id:
        rule = session.get(Rule, a.rule_id)
        sells = (rule.state or {}).get("selling", {}).get(a.id) if rule else None
        if sells == "all":
            return held
        lots = selling_lots(session, sells)
        return min(sum(lot.qty_e12 for lot in lots), held) if lots else None
    return None


def selling_lots(session: Session, sells: Any) -> list[RuleLot]:
    """The lots of a rule's sell under way, from its state's "selling": {"lots": [ids, oldest first], "stop"}, or one
    lot's id (a sell from before 2026-12-25)."""
    ids = sells["lots"] if isinstance(sells, dict) else [sells] if sells and sells != "all" else []
    return [lot for i in ids if (lot := session.get(RuleLot, i)) is not None]


def skip(session: Session, user_key: str, approval_id: str, now: datetime) -> Approval:
    """Records that the user skipped the trade. Commits."""
    a = session.get(Approval, approval_id)
    if a is None or a.user_key != user_key:
        raise not_found("We couldn't find that trade.")
    with accounts.account_lock(a.account_id):
        a = _own_pending(session, user_key, approval_id)
        a.status, a.decided_at, a.status_reason = "skipped", now, "You skipped it."
        _close_inbox(session, a)
        ledger.add_entry(session, user_key=user_key, account_id=a.account_id, kind="approval_skipped", now=now,
                         title=f"You skipped: {router.label(intent_from_approval(a), lower=True)}", why=a.why,
                         ref_id=a.id, amount_cents=a.usd_cents, detail="Nothing was traded.")
        session.commit()
    return a


def _expire(session: Session, a: Approval, now: datetime) -> None:
    a.status, a.decided_at, a.status_reason = "expired", now, EXPIRED
    _close_inbox(session, a)
    what = router.label(intent_from_approval(a), lower=True)
    ledger.add_entry(session, user_key=a.user_key, account_id=a.account_id, kind="approval_expired", now=now,
                     title=f"Expired: {what}", why=a.why, ref_id=a.id, amount_cents=a.usd_cents,
                     detail="It wasn't approved in time, so nothing was traded.")
    ledger.add_inbox(session, user_key=a.user_key, kind="approval_expired", now=now,
                     title="A suggested trade expired", body=f"{what.capitalize()}: it wasn't approved in time, "
                                                             "so nothing was traded.")


def expire_due(session: Session, now: datetime) -> None:
    """Job: expires pending approvals past their time."""
    due = session.scalars(select(Approval).where(Approval.status == "pending", Approval.expires_at <= now))
    for a in list(due):
        with accounts.account_lock(a.account_id):
            session.refresh(a)
            if a.status == "pending":
                _expire(session, a, now)
            session.commit()


scheduler.register("approval_expiry", 30, expire_due)
