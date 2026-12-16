"""Recurring stock buys: a stock or fund, an amount and a schedule, bought at the market open in its mode.

Schedule (New York time): `day` every trading day, `week` on `weekday` (0 = Monday ... 4 = Friday), `month` on the
first weekday of each month, each at 9:35, just after the open. A run that falls on a day the market is shut (a
holiday) waits for the next open. A run due while trading is paused is skipped, not made up (a pause means stop).

Each run is a hand order (stocks.place): every check a buy by hand has (your access tier, the kill switch, free cash,
your limits) applies. Auto-trade sends it at once, with the auto-trading permission (one permission for all
automatic trading) and within its cap a trade; otherwise the run waits for your OK. Approve each trade: the run waits
until the market closes; Approve sends it, Skip drops it, and at the close it lapses.

PLACEHOLDERS (data, never wording in the app): at most 20 live recurring stock buys a customer.
"""

import logging
from datetime import UTC, datetime, time, timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from . import ledger, scheduler, stocklevels, stockmix, stocks
from .broker import BrokerError
from .errors import ApiError, bad_request, not_found
from .models import StockRecurringBuy, User, iso
from .money import MAX_AMOUNT_CENTS, MIN_ORDER_CENTS, usd
from .stocks import NEW_YORK

log = logging.getLogger(__name__)
EVERY = ("day", "week", "month")
WEEKDAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday")
MODES = ("approve", "auto")
OPEN_AT = time(9, 35)  # New York: five minutes after the open
RETRY = timedelta(minutes=5)
MAX_LIVE = 20  # placeholder
LIVE = ("active", "paused")


def _at(day: Any) -> datetime:
    return datetime.combine(day, OPEN_AT, tzinfo=NEW_YORK).astimezone(UTC)


def next_run(every: str, weekday: int | None, after: datetime) -> datetime:
    """The first scheduled time strictly after `after` (weekends skipped; holidays wait at run time)."""
    d = after.astimezone(NEW_YORK).date()
    if every == "month":
        first = d.replace(day=1)
        for month_start in (first, (first + timedelta(days=32)).replace(day=1)):
            day = month_start
            while day.weekday() >= 5:
                day += timedelta(days=1)
            if _at(day) > after:
                return _at(day)
    for i in range(15):
        day = d + timedelta(days=i)
        if day.weekday() < 5 and (every != "week" or day.weekday() == weekday) and _at(day) > after:
            return _at(day)
    raise ValueError(f"no run after {after}")  # unreachable


def when_text(every: str, weekday: int | None) -> str:
    if every == "week":
        return f"every {WEEKDAYS[weekday or 0]}"
    return "every trading day" if every == "day" else "on the first trading day of each month"


def _m(cents: int) -> str:
    return f"${cents / 100:,.2f}"


def what(rb: StockRecurringBuy) -> str:
    """"$50.00 of SPY every Monday"."""
    return f"{_m(rb.usd_cents)} of {rb.symbol} {when_text(rb.every, rb.weekday)}"


def to_json(rb: StockRecurringBuy) -> dict[str, Any]:
    waiting = None if rb.waiting_since is None else {
        "since": iso(rb.waiting_since), "until": iso(rb.waiting_until), "note": rb.waiting_note}
    return {"id": rb.id, "symbol": rb.symbol, "usd": usd(rb.usd_cents), "every": rb.every, "weekday": rb.weekday,
            "mode": rb.mode, "status": rb.status, "nextRunAt": iso(rb.next_run_at), "waiting": waiting}


def list_for(session: Session, user: User) -> list[StockRecurringBuy]:
    return list(session.scalars(select(StockRecurringBuy).where(
        StockRecurringBuy.user_key == user.key, StockRecurringBuy.status != "deleted")
        .order_by(StockRecurringBuy.created_at.desc())))


def get_own(session: Session, user: User, rb_id: str) -> StockRecurringBuy:
    rb = session.get(StockRecurringBuy, rb_id)
    if rb is None or rb.user_key != user.key or rb.status == "deleted":
        raise not_found("We couldn't find that recurring buy.")
    return rb


def _validate(session: Session, user: User, now: datetime, symbol: str, cents: int, every: str,
              weekday: int | None, mode: str) -> tuple[str, int | None]:
    """Checks a recurring buy; returns (symbol as the broker has it, weekday as stored)."""
    svc = stocks.get_stocks()
    if not svc.on:
        raise ApiError(503, "stocks_off", stocks.OFF)
    asset = svc.asset(symbol, now)
    if asset is None:
        raise bad_request("unknown_stock", "That stock can't be traded here.")
    stocklevels.check_locked(stocklevels.get_profile(session, user.key), asset, "buy", now)  # Training wheels: funds
    if cents < MIN_ORDER_CENTS:
        raise bad_request("too_small", "The smallest recurring buy is $1.")
    if cents > MAX_AMOUNT_CENTS:
        raise bad_request("too_big", "The largest recurring buy is $10,000,000.")
    if every not in EVERY:
        raise bad_request("bad_schedule", "Pick every trading day, week or month.")
    if mode not in MODES:
        raise bad_request("bad_mode", "Pick Auto-trade or Approve each trade.")
    stockmix._check_mode(session, user.key, mode, now)  # Auto-trade needs the permission
    if every != "week":
        return asset.symbol, None
    if weekday is None or not 0 <= weekday <= 4:
        raise bad_request("bad_weekday", "Pick a weekday, Monday to Friday, for a weekly buy.")
    return asset.symbol, weekday


def create(session: Session, user: User, now: datetime, *, symbol: str, cents: int, every: str,
           weekday: int | None, mode: str) -> StockRecurringBuy:
    """Saves a new recurring stock buy and ledgers it. Commits."""
    symbol, weekday = _validate(session, user, now, symbol, cents, every, weekday, mode)
    live = session.scalar(select(func.count()).select_from(StockRecurringBuy).where(
        StockRecurringBuy.user_key == user.key, StockRecurringBuy.status.in_(LIVE))) or 0
    if live >= MAX_LIVE:
        raise bad_request("too_many", f"You can have up to {MAX_LIVE} recurring stock buys. Delete one first.")
    rb = StockRecurringBuy(user_key=user.key, symbol=symbol, usd_cents=cents, every=every, weekday=weekday,
                           mode=mode, status="active", created_at=now, next_run_at=next_run(every, weekday, now))
    session.add(rb)
    session.flush()
    _ledger(session, rb, now, "Recurring buy set up")
    session.commit()
    return rb


def update(session: Session, user: User, rb: StockRecurringBuy, now: datetime,
           changes: dict[str, Any]) -> StockRecurringBuy:
    """Changes any of symbol, cents, every, weekday, mode, status ("active" | "paused"). Commits."""
    status = changes.get("status", rb.status)
    if status not in LIVE:
        raise bad_request("bad_status", "A recurring buy can be active or paused.")
    every = changes.get("every", rb.every)
    symbol, weekday = _validate(session, user, now, changes.get("symbol", rb.symbol),
                                changes.get("cents", rb.usd_cents), every, changes.get("weekday", rb.weekday),
                                changes.get("mode", rb.mode))
    resumed = rb.status == "paused" and status == "active"
    paused_now = rb.status == "active" and status == "paused"
    if (every, weekday) != (rb.every, rb.weekday) or resumed:
        rb.next_run_at = next_run(every, weekday, now)
    rb.symbol, rb.usd_cents, rb.every, rb.weekday = symbol, changes.get("cents", rb.usd_cents), every, weekday
    rb.mode, rb.status = changes.get("mode", rb.mode), status
    if status == "paused":
        _drop(session, rb, now, "skipped", "Cancelled when you paused this recurring buy.")
    _ledger(session, rb, now, "Recurring buy paused" if paused_now else "Recurring buy resumed" if resumed
            else "Recurring buy changed")
    session.commit()
    return rb


def delete(session: Session, user: User, rb: StockRecurringBuy, now: datetime) -> None:
    """Stops it for good (the row stays). Commits."""
    rb.status = "deleted"
    _drop(session, rb, now, "skipped", "Cancelled when you deleted this recurring buy.")
    _ledger(session, rb, now, "Recurring buy deleted")
    session.commit()


def _ledger(session: Session, rb: StockRecurringBuy, now: datetime, title: str) -> None:
    mode = "Auto-trade" if rb.mode == "auto" else "Approve each trade"
    ledger.add_entry(session, user_key=rb.user_key, kind="rule_changed", now=now, title=f"{title}: {what(rb)}",
                     detail=f"Bought at the market open, {mode}.", ref_id=rb.id, amount_cents=rb.usd_cents)


# --- waiting for your OK ---

def _message_id(rb: StockRecurringBuy) -> str:
    return f"stockrecurring:{rb.id}:{iso(rb.waiting_since)}"


def _wait(session: Session, rb: StockRecurringBuy, until: datetime, note: str | None, now: datetime) -> None:
    rb.waiting_since, rb.waiting_until, rb.waiting_note = now, until, note
    title = f"Waiting for your OK: buy {_m(rb.usd_cents)} of {rb.symbol}"
    body = " ".join(filter(None, ["Your recurring buy. Approve it or skip it by the market close.", note]))
    ledger.add_entry(session, user_key=rb.user_key, kind="approval_created", now=now, title=title, detail=body,
                     ref_id=rb.id, amount_cents=rb.usd_cents)
    ledger.add_inbox(session, user_key=rb.user_key, kind="stock_recurring_waiting", title=title, body=body, now=now,
                     dedupe_key=ledger.approval_message_key(_message_id(rb)))


def _drop(session: Session, rb: StockRecurringBuy, now: datetime, status: str, detail: str) -> None:
    """Ends what waits for your OK, if anything (skipped or expired). Does not commit."""
    if rb.waiting_since is None:
        return
    ledger.close_approval_message(session, _message_id(rb), status)
    kind, word = ("approval_expired", "Lapsed") if status == "expired" else ("approval_skipped", "Skipped")
    ledger.add_entry(session, user_key=rb.user_key, kind=kind, now=now,
                     title=f"{word}: buy {_m(rb.usd_cents)} of {rb.symbol}", detail=detail, ref_id=rb.id,
                     amount_cents=rb.usd_cents)
    rb.waiting_since = rb.waiting_until = rb.waiting_note = None


def approve(session: Session, user: User, rb: StockRecurringBuy, now: datetime) -> dict[str, Any]:
    """Sends the waiting buy as a hand order. Raises 400 with the reason when it isn't sent (it keeps waiting, unless
    the broker refused it). Commits."""
    if rb.waiting_since is None:
        raise bad_request("nothing_waiting", "Nothing is waiting for your OK on this recurring buy.")
    if rb.waiting_until is not None and now >= rb.waiting_until:
        _drop(session, rb, now, "expired", "It waited past the market close, so nothing was bought.")
        session.commit()
        raise bad_request("expired", "This buy waited past the market close, so nothing was bought.")
    message = _message_id(rb)
    rb.waiting_since = rb.waiting_until = rb.waiting_note = None  # cleared in the same commit as the order
    try:
        order = stocks.place(session, user, rb.symbol, "buy", rb.usd_cents, False, now, label="You approved")
    except ApiError:
        session.rollback()  # still waiting: the reason goes back to you, to try again or skip
        raise
    ledger.close_approval_message(session, message, "approved")
    session.commit()
    return {"orderId": order.id}


def skip(session: Session, rb: StockRecurringBuy, now: datetime) -> None:
    if rb.waiting_since is None:
        raise bad_request("nothing_waiting", "Nothing is waiting for your OK on this recurring buy.")
    _drop(session, rb, now, "skipped", "You skipped this run. The next one comes as planned.")
    session.commit()


# --- the job ---

def _auto_blocked(session: Session, rb: StockRecurringBuy, now: datetime) -> str | None:
    """Why an Auto-trade run waits for your OK instead, or None."""
    p = stockmix._permission(session, rb.user_key, now)
    if p is None:
        return "Auto-trade needs the auto-trading permission, so this waits for your OK."
    if p.max_per_trade_cents is not None and rb.usd_cents > p.max_per_trade_cents:
        return f"It's over the auto-trading permission's cap of {_m(p.max_per_trade_cents)} a trade, so it waits."
    return None


def run_due(session: Session, now: datetime) -> None:
    """Job: lapses buys that waited past the close, then makes each run that is due, in its mode."""
    for rb in session.scalars(select(StockRecurringBuy).where(StockRecurringBuy.waiting_until <= now)).all():
        _drop(session, rb, now, "expired", "It waited past the market close, so nothing was bought.")
    session.commit()
    due = session.scalars(select(StockRecurringBuy).where(
        StockRecurringBuy.status == "active", StockRecurringBuy.next_run_at <= now)
        .order_by(StockRecurringBuy.next_run_at)).all()
    for rb in due:
        try:
            _run_one(session, rb, now)
        except Exception:
            log.exception("recurring stock buy %s failed", rb.id)
            session.rollback()


def _run_one(session: Session, rb: StockRecurringBuy, now: datetime) -> None:
    session.refresh(rb)  # the customer may have changed it since the job started
    if rb.status != "active" or rb.next_run_at > now:
        return
    svc = stocks.get_stocks()
    if not svc.on:
        rb.next_run_at = next_run(rb.every, rb.weekday, now)
        session.commit()
        return
    try:
        clock = svc.clock(now)
    except BrokerError:
        rb.next_run_at = now + RETRY  # the market's hours are unknown: try again shortly
        session.commit()
        return
    if not clock.is_open:  # a holiday (or a late start): the same run waits for the open
        rb.next_run_at = max(clock.next_open + timedelta(minutes=5), now + RETRY)
        session.commit()
        return
    rb.next_run_at = next_run(rb.every, rb.weekday, now)
    user = session.get(User, rb.user_key, populate_existing=True)
    if user is None or user.paused or rb.waiting_since is not None:  # paused: this run is skipped
        session.commit()
        return
    blocked = _auto_blocked(session, rb, now) if rb.mode == "auto" else None
    if rb.mode == "approve" or blocked:
        _wait(session, rb, clock.next_close, blocked, now)
        session.commit()
        return
    session.commit()  # the next run is kept even when this buy isn't made
    try:
        stocks.place(session, user, rb.symbol, "buy", rb.usd_cents, False, now, label="Recurring buy sent")
    except ApiError as e:
        session.rollback()
        title = f"Recurring buy not made: {_m(rb.usd_cents)} of {rb.symbol}"
        ledger.add_entry(session, user_key=rb.user_key, kind="blocked", now=now, title=title, detail=e.message,
                         ref_id=rb.id, amount_cents=rb.usd_cents)
        ledger.add_inbox(session, user_key=rb.user_key, kind="blocked", title=title, body=e.message, now=now)
        session.commit()


scheduler.register("stock_recurring_buys", 60, run_due)
