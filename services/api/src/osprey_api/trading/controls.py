"""Customer controls: Pause everything, resume, and the daily, weekly and monthly loss limits (spec section 9)."""

from datetime import datetime, time, timedelta

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from .. import accounts, ledger, pretend, scheduler
from ..models import LedgerEntry, MonthlyLossLimit, Permission, User
from . import approvals, catchup

TITLES = {"user": "You paused everything", "daily_loss_limit": "Paused: daily loss limit reached",
          "weekly_loss_limit": "Paused: weekly loss limit reached",
          "monthly_loss_limit": "Paused: monthly loss limit reached",
          "wallet_short": "Paused: your wallet holds less than Osprey's books",  # the real books
          "order_lost": "Paused: look at an order in your Coinbase"}  # coinbase/worker.py


def revoke_permission(session: Session, user_key: str, now: datetime, detail: str) -> bool:
    """Turns off an active auto-trading permission (ledger entry). Returns whether one was active."""
    p = session.get(Permission, user_key)
    if p is None or p.status != "active":
        return False
    p.status, p.revoked_at = "revoked", now
    ledger.add_entry(session, user_key=user_key, kind="permission_revoked", now=now,
                     title="Auto-trading permission turned off", detail=detail)
    return True


def pause_everything(session: Session, user: User, now: datetime, reason: str = "user",
                     detail: str | None = None) -> None:
    """Stops all automatic trading. By the user (reason "user"), it also cancels waiting trades and turns off the
    auto-trading permission. Loss-limit pauses ("daily_", "weekly_" and "monthly_loss_limit") only pause. Nothing is
    sold. When the user runs stock mixes it commits part way (stockmix.skip_waiting commits the pause with their skipped
    rebalances, under each paper account's lock); the caller commits the rest."""
    if user.paused and user.pause_reason == reason:
        return
    user.paused, user.pause_reason, user.paused_at = True, reason, now
    if reason == "user":
        from .. import stockmix

        cancelled = approvals.cancel_pending(session, user.key, now, "Cancelled when you paused everything.")
        for a in reversed(cancelled):  # a strategy's waiting trade is asked again after Resume (newest noted last)
            catchup.note_cancelled(session, a, now)
        # A stock mix's waiting rebalance is skipped too: the mix asks again in a later session if it's still off.
        n = len(cancelled) + stockmix.skip_waiting(session, user.key, now, "Cancelled when you paused everything.")
        revoked = revoke_permission(session, user.key, now, "Turned off when you paused everything.")
        parts = ["No automatic trades will run until you resume."]
        if n:
            parts.append(f"{n} waiting trade{'s were' if n > 1 else ' was'} cancelled.")
        if revoked:
            parts.append("The auto-trading permission was turned off; grant it again after you resume.")
        detail = detail or " ".join(parts)
    detail = detail or "No automatic trades will run until you resume. Nothing was sold."
    ledger.add_entry(session, user_key=user.key, kind="paused", now=now, title=TITLES.get(reason, "Paused"),
                     detail=detail)
    ledger.add_inbox(session, user_key=user.key, kind="paused", now=now, title=TITLES.get(reason, "Paused"),
                     body=detail)


def resume(session: Session, user: User, now: datetime) -> None:
    """Turns automatic trading back on (the permission must be granted again), then strategies catch up on the
    trades they are owed, at today's prices. Recurring buys missed while paused are not made up. Commits."""
    if not user.paused:
        return
    user.paused, user.pause_reason, user.paused_at = False, None, None
    ledger.add_entry(session, user_key=user.key, kind="resumed", now=now, title="Trading is back on",
                     detail="Automatic trading can run again. Strategies catch up to their latest targets at "
                            "today's prices. Auto-trade needs the auto-trading permission.")
    session.commit()
    catchup.catch_up(session, user.key, now, "resume")


def loss_pct(session: Session, user_key: str, since: datetime, now: datetime) -> float | None:
    """How far the account fell since `since`, in % of its value then (cash in and out left out). None if unknown."""
    acc = accounts.current_account(session, user_key, now)
    base = accounts.value_at_or_before(session, acc.id, since)
    if base is not None:
        net = accounts.net_cash_in_cents(session, acc.id, since)
    elif acc.opened_at >= since:
        base, net = acc.start_cents, accounts.net_cash_in_cents(session, acc.id)
    else:
        return None
    v = accounts.account_value_cents(session, acc.id)
    if v is not None and base <= 0 < base + net and accounts.is_real(user_key):
        return (base + net - v) / (base + net) * 100  # the real book opens at $0: of what came in since
    if v is None or base <= 0:
        return None
    return (base + net - v) / base * 100


def monthly_loss_limit(session: Session, user_key: str) -> float | None:
    """The customer's monthly loss limit in percent, or None (off)."""
    row = session.get(MonthlyLossLimit, user_key)
    return row.pct if row is not None else None


def set_monthly_loss_limit(session: Session, user_key: str, pct: float | None) -> None:
    """Sets it, or turns it off (None). Does not commit."""
    row = session.get(MonthlyLossLimit, user_key)
    if row is not None and pct is None:
        session.delete(row)
    elif row is not None and pct is not None:
        row.pct = pct
    elif pct is not None:
        session.add(MonthlyLossLimit(user_key=user_key, pct=pct))
    session.flush()


def check_loss_limits(session: Session, now: datetime) -> None:
    """Job: pauses everything automatic when the account fell past the user's daily, weekly or monthly loss limit
    (UTC day, ISO week, calendar month). It doesn't sell. Once resumed by hand, the same limit doesn't pause again in
    the same day, week or month."""
    day = datetime.combine(now.date(), time(0), now.tzinfo)
    week = day - timedelta(days=now.weekday())
    month = day.replace(day=1)
    users = session.scalars(select(User).where(User.paused.is_(False), or_(
        User.daily_loss_limit_pct.is_not(None), User.weekly_loss_limit_pct.is_not(None),
        User.key.in_(select(MonthlyLossLimit.user_key)))))
    for user in list(users):
        if pretend.is_off(user.key):
            continue  # it would read the old pretend account
        with accounts.account_lock(accounts.current_account(session, user.key, now).id):  # no trade mid-valuation
            session.refresh(user)
            _check_user(session, user, day, week, month, now)
            session.commit()


def _check_user(session: Session, user: User, day: datetime, week: datetime, month: datetime, now: datetime) -> None:
    monthly = monthly_loss_limit(session, user.key)
    for reason, pct, since, when in (("daily_loss_limit", user.daily_loss_limit_pct, day, "today"),
                                     ("weekly_loss_limit", user.weekly_loss_limit_pct, week, "this week"),
                                     ("monthly_loss_limit", monthly, month, "this month")):
        if pct is None or user.paused:
            continue
        fell = loss_pct(session, user.key, since, now)
        if fell is None or fell < pct or session.scalars(select(LedgerEntry.seq).where(
                LedgerEntry.user_key == user.key, LedgerEntry.kind == "paused", LedgerEntry.at >= since,
                LedgerEntry.title == TITLES[reason]).limit(1)).first() is not None:
            continue
        word = reason.split("_")[0]
        pause_everything(session, user, now, reason, detail=(
            f"Your account fell {fell:.1f}% {when}, past your {word} loss limit of {pct:g}%. Automatic "
            "trading is paused. Nothing was sold: you still hold your coins, and they keep moving with prices. "
            "Resume in Account when you're ready."))


scheduler.register("loss_limits", 300, check_loss_limits)
