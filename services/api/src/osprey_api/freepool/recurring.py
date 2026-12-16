"""Recurring buys (spec section 8): a coin, an amount and a schedule (hour, day, week or month), run in its mode.

Schedule: `hour` runs at the top of every hour; `day` at hourUtc; `week` on `weekday` (0 = Monday ... 6 = Sunday)
at hourUtc; `month` on the 1st at hourUtc. A missed run happens once, then the schedule carries on from now. A run
due while trading is paused is skipped, not made up (a pause means stop). A run that a passing cause stopped (live
prices, a failed check) is retried every 5 minutes until it is made or the next run is due.

On the owner's real book a recurring buy is of a real coin, and each run is a swap on Base: it owes nothing while on
its way, and if it ends without buying for a passing cause the worker leaves the run to retry here
(realcrypto/book.py).
"""

import logging
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import accounts, ledger, prices, scheduler
from ..errors import bad_request, not_found
from ..models import Account, CatchUp, RecurringBuy, User, iso
from ..money import MAX_AMOUNT_CENTS, MIN_ORDER_CENTS, usd
from ..realcrypto import book as real_book
from ..realcrypto import coins as real_coins
from ..trading.catchup import PASSING, RETRIED
from ..trading.intent import SubmitResult, TradeIntent
from ..trading.router import submit
from . import MODES, cancel_pending, dollars

log = logging.getLogger(__name__)
EVERY = ("hour", "day", "week", "month")
WEEKDAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")


def next_run(every: str, weekday: int | None, hour_utc: int | None, after: datetime) -> datetime:
    """The first scheduled time strictly after `after`."""
    if every == "hour":
        return after.replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)
    t = after.replace(hour=hour_utc or 0, minute=0, second=0, microsecond=0)
    if every == "day":
        return t if t > after else t + timedelta(days=1)
    if every == "week":
        t += timedelta(days=((weekday or 0) - after.weekday()) % 7)
        return t if t > after else t + timedelta(days=7)
    t = t.replace(day=1)  # month: the 1st
    if t <= after:
        t = t.replace(year=t.year + 1, month=1) if t.month == 12 else t.replace(month=t.month + 1)
    return t


def when_text(every: str, weekday: int | None) -> str:
    if every == "week":
        return f"every {WEEKDAYS[weekday or 0]}"
    return f"every {every}"


def why(rb: RecurringBuy) -> str:
    return f"Your recurring buy: {dollars(rb.usd_cents)} of {rb.coin} {when_text(rb.every, rb.weekday)}"


def to_json(rb: RecurringBuy) -> dict[str, Any]:
    return {"id": rb.id, "coin": rb.coin, "usd": usd(rb.usd_cents), "every": rb.every, "weekday": rb.weekday,
            "hourUtc": rb.hour_utc, "mode": rb.mode, "status": rb.status, "nextRunAt": iso(rb.next_run_at)}


def list_for(session: Session, user: User, now: datetime) -> list[RecurringBuy]:
    acc = accounts.current_account(session, user.key, now)
    return list(session.scalars(select(RecurringBuy).where(
        RecurringBuy.account_id == acc.id, RecurringBuy.status != "deleted").order_by(RecurringBuy.created_at.desc())))


def get_own(session: Session, user: User, rb_id: str) -> RecurringBuy:
    rb = session.get(RecurringBuy, rb_id)
    if rb is None or rb.user_key != user.key or rb.status == "deleted":
        raise not_found("We couldn't find that recurring buy.")
    return rb


def _validate(user: User, coin: str, cents: int, every: str, weekday: int | None, hour_utc: int | None,
              mode: str, new_coin: bool = True) -> tuple[int | None, int | None]:
    """Checks a schedule; returns (weekday, hourUtc) as stored (unused parts are None). Any coin we trade. The coin
    isn't checked when `new_coin` is False (a paused buy keeping its coin), so a buy of a coin Coinbase no longer
    lists, or real money no longer trades, can still be paused (and deleted)."""
    if new_coin and not prices.tradable(coin):
        raise bad_request("unknown_coin", "That coin can't be bought here.")
    if new_coin and accounts.is_real(user.key) and not real_coins.is_tradable(coin):
        raise bad_request("coin_not_real", f"Real money trades only {', '.join(real_coins.tradable())} for now.")
    if cents < MIN_ORDER_CENTS:
        raise bad_request("too_small", "The smallest recurring buy is $1.")
    if cents > MAX_AMOUNT_CENTS:
        raise bad_request("too_big", "The largest recurring buy is $10,000,000.")
    if every not in EVERY:
        raise bad_request("bad_schedule", "Pick every hour, day, week or month.")
    if mode not in MODES:
        raise bad_request("bad_mode", "Pick Auto-trade or Approve each trade.")
    if every == "hour":
        return None, None
    if hour_utc is None or not 0 <= hour_utc <= 23:
        raise bad_request("bad_hour", "Pick an hour of the day (UTC, 0 to 23) for this recurring buy.")
    if every != "week":
        return None, hour_utc
    if weekday is None or not 0 <= weekday <= 6:
        raise bad_request("bad_weekday", "Pick a day of the week for a weekly buy.")
    return weekday, hour_utc


def create(session: Session, user: User, now: datetime, *, coin: str, cents: int, every: str,
           weekday: int | None, hour_utc: int | None, mode: str) -> RecurringBuy:
    """Saves a new recurring buy and ledgers it. Commits."""
    weekday, hour_utc = _validate(user, coin, cents, every, weekday, hour_utc, mode)
    acc = accounts.current_account(session, user.key, now)
    rb = RecurringBuy(user_key=user.key, account_id=acc.id, coin=coin, usd_cents=cents, every=every,
                      weekday=weekday, hour_utc=hour_utc, mode=mode, status="active", created_at=now,
                      next_run_at=next_run(every, weekday, hour_utc, now))
    session.add(rb)
    session.flush()
    _ledger(session, rb, now, "Recurring buy set up")
    session.commit()
    return rb


def update(session: Session, user: User, rb: RecurringBuy, now: datetime, changes: dict[str, Any]) -> RecurringBuy:
    """Changes any of coin, cents, every, weekday, hour_utc, mode, status ("active" | "paused"). Commits."""
    status = changes.get("status", rb.status)
    if status not in ("active", "paused"):
        raise bad_request("bad_status", "A recurring buy can be active or paused.")
    every, coin = changes.get("every", rb.every), changes.get("coin", rb.coin)
    weekday, hour_utc = _validate(
        user, coin, changes.get("cents", rb.usd_cents), every, changes.get("weekday", rb.weekday),
        changes.get("hour_utc", rb.hour_utc), changes.get("mode", rb.mode),
        new_coin=coin != rb.coin or status == "active")
    schedule_changed = (every, weekday, hour_utc) != (rb.every, rb.weekday, rb.hour_utc)
    resumed = rb.status == "paused" and status == "active"
    rb_was_active = rb.status == "active"
    before = (rb.coin, rb.usd_cents, rb.mode)
    rb.coin, rb.usd_cents = changes.get("coin", rb.coin), changes.get("cents", rb.usd_cents)
    rb.every, rb.weekday, rb.hour_utc, rb.mode = every, weekday, hour_utc, changes.get("mode", rb.mode)
    rb.status = status
    if schedule_changed or resumed:
        rb.next_run_at = next_run(every, weekday, hour_utc, now)
    if status == "paused":
        cancel_pending(session, user.key, "recurring", rb.id, now, "Cancelled when you paused this recurring buy.")
    if (rb.coin, rb.usd_cents, rb.mode) != before:  # a real swap not sent yet was made for the old ones
        with accounts.account_lock(rb.account_id):
            real_book.cancel_queued_for(session, user.key, source="recurring", source_id=rb.id, now=now,
                                        code="source_changed", reason="Cancelled when you changed this recurring buy.")
    paused_now = status == "paused" and rb_was_active
    _ledger(session, rb, now, "Recurring buy paused" if paused_now else "Recurring buy resumed" if resumed
            else "Recurring buy changed")
    session.commit()
    return rb


def delete(session: Session, user: User, rb: RecurringBuy, now: datetime) -> None:
    """Stops it for good (the row stays). Commits."""
    rb.status = "deleted"
    cancel_pending(session, user.key, "recurring", rb.id, now, "Cancelled when you deleted this recurring buy.")
    _ledger(session, rb, now, "Recurring buy deleted")
    session.commit()


def _ledger(session: Session, rb: RecurringBuy, now: datetime, title: str) -> None:
    hour = "" if rb.hour_utc is None else f" at {rb.hour_utc:02d}:00 UTC"
    on = " on the 1st" if rb.every == "month" else ""
    mode = "Auto-trade" if rb.mode == "auto" else "Approve each trade"
    ledger.add_entry(session, user_key=rb.user_key, account_id=rb.account_id, kind="rule_changed", now=now,
                     title=f"{title}: {dollars(rb.usd_cents)} of {rb.coin} {when_text(rb.every, rb.weekday)}",
                     detail=f"Runs {when_text(rb.every, rb.weekday)}{on}{hour}, {mode}.", ref_id=rb.id,
                     amount_cents=rb.usd_cents)


def run_due(session: Session, now: datetime) -> None:
    """Job: makes each recurring buy that is due, in its mode, then schedules its next run."""
    due = session.scalars(select(RecurringBuy).where(RecurringBuy.status == "active", RecurringBuy.next_run_at <= now)
                          .order_by(RecurringBuy.next_run_at)).all()
    for rb in due:
        try:
            _run_one(session, rb, now)
        except Exception:
            log.exception("recurring buy %s failed", rb.id)
            session.rollback()


def _run_one(session: Session, rb: RecurringBuy, now: datetime) -> None:
    acc = session.get(Account, rb.account_id, populate_existing=True)
    user = session.get(User, rb.user_key, populate_existing=True)
    session.refresh(rb)  # the user may have changed it since the job started
    if rb.status != "active" or rb.next_run_at > now:
        return
    scheduled = rb.next_run_at
    rb.next_run_at = next_run(rb.every, rb.weekday, rb.hour_utc, now)
    if acc is None or acc.status != "open" or user is None or user.paused:  # paused: this run is skipped
        _forget(session, rb.id)
        session.commit()
        return
    r = submit(session, _intent(rb, why(rb), str(iso(scheduled))), now)
    _owe(session, rb, r, scheduled, now)
    session.commit()


def _intent(rb: RecurringBuy, line: str, decision_key: str, quiet_code: str | None = None) -> TradeIntent:
    return TradeIntent(account_id=rb.account_id, pool="free", coin=rb.coin, side="buy", usd_cents=rb.usd_cents,
                       source="recurring", why=line, mode=rb.mode,  # type: ignore[arg-type]
                       source_id=rb.id, source_name="Recurring buy", decision_key=decision_key,
                       quiet_code=quiet_code)


def _owe(session: Session, rb: RecurringBuy, r: SubmitResult, run_at: datetime, now: datetime) -> None:
    """Keeps a run that a passing cause stopped, to retry; otherwise nothing is owed. Does not commit."""
    if r.duplicate:
        return
    if r.status != "blocked" or r.code not in PASSING:
        _forget(session, rb.id)
        return
    row = session.get(CatchUp, f"recurring:{rb.id}")
    if row is None:
        row = CatchUp(key=f"recurring:{rb.id}", user_key=rb.user_key, account_id=rb.account_id, recurring_id=rb.id,
                      coin=rb.coin, why=why(rb), since=run_at)
        session.add(row)
    row.cause, row.updated_at = r.code, now


def _forget(session: Session, rb_id: str) -> None:
    row = session.get(CatchUp, f"recurring:{rb_id}")
    if row is not None:
        session.delete(row)


def retry_due(session: Session, now: datetime) -> None:
    """Job: retries each run that a passing cause stopped, until it is made or the recurring buy's next run is due.
    Paused (by the user, everything, or a loss limit), it is dropped: a pause means stop."""
    for key in list(session.scalars(select(CatchUp.key).where(CatchUp.recurring_id.is_not(None)))):
        try:
            _retry_one(session, key, now)
        except Exception:
            log.exception("recurring buy retry %s failed", key)
            session.rollback()


def _retry_one(session: Session, key: str, now: datetime) -> None:
    row = session.get(CatchUp, key)
    if row is None:
        return
    with accounts.account_lock(row.account_id):
        row = session.get(CatchUp, key, populate_existing=True)
        rb = session.get(RecurringBuy, row.recurring_id, populate_existing=True) if row and row.recurring_id else None
        if row is None or rb is None:
            session.commit()
            return
        acc = session.get(Account, rb.account_id, populate_existing=True)
        user = session.get(User, rb.user_key, populate_existing=True)
        if (rb.status != "active" or now >= rb.next_run_at or acc is None or acc.status != "open" or user is None
                or user.paused):
            session.delete(row)
            session.commit()
            return
        line = f"{RETRIED.get(row.cause, 'Retried.')} {why(rb)}"
        r = submit(session, _intent(rb, line, f"{iso(row.since)}:retry:{iso(now)}", row.cause), now)
        _owe(session, rb, r, row.since, now)
        session.commit()


scheduler.register("recurring_buys", 30, run_due)
scheduler.register("recurring_retries", 300, retry_due)
