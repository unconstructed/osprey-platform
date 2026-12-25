"""The pretend bank (spec section 10), and cash added to a paper account. No real money moves; real ones come later
through Coinbase or MoonPay."""

from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from . import accounts, ledger, scheduler
from .config import get_settings
from .errors import bad_request
from .models import BankLink, Transfer, User, iso
from .money import MAX_AMOUNT_CENTS, MIN_ORDER_CENTS


def money(cents: int) -> str:
    return f"${cents / 100:,.2f}"


def bank_json(session: Session, user_key: str) -> dict[str, Any]:
    link = session.get(BankLink, user_key)
    # All of them: the app adds them up to leave added cash out of the week's and month's change.
    transfers = session.scalars(select(Transfer).where(Transfer.user_key == user_key)
                                .order_by(Transfer.created_at.desc()))
    return {"linked": None if link is None else {"name": link.name, "last4": link.last4,
                                                 "linkedAt": iso(link.linked_at)},
            "transfers": [t.to_json() for t in transfers]}


def link(session: Session, user: User, name: str, last4: str, now: datetime) -> None:
    name = name.strip()
    if not 1 <= len(name) <= 40 or not (len(last4) == 4 and last4.isdigit()):
        raise bad_request("bad_bank", "Pick a bank name and four made-up digits.")
    row = session.get(BankLink, user.key)
    if row is None:
        session.add(BankLink(user_key=user.key, name=name, last4=last4, linked_at=now))
    else:
        row.name, row.last4, row.linked_at = name, last4, now


def unlink(session: Session, user: User) -> None:
    row = session.get(BankLink, user.key)
    if row is not None:
        session.delete(row)


def _check_amount(cents: int) -> None:
    if cents < MIN_ORDER_CENTS:
        raise bad_request("too_small", "The smallest transfer is $1.")
    if cents > MAX_AMOUNT_CENTS:
        raise bad_request("too_big", "The most you can move at once is $10,000,000.")


def transfer(session: Session, user: User, kind: str, cents: int, now: datetime) -> Transfer:
    """kind: deposit (pending ACH), withdrawal (cash taken out now, pending ACH), card (instant) or paper (instant: Add
    cash on a paper account, no bank). Commits."""
    _check_amount(cents)
    link_row = session.get(BankLink, user.key)
    instant = kind in ("card", "paper")
    if not instant and link_row is None:
        raise bad_request("no_bank", "Link a pretend bank first.")
    acc = accounts.current_account(session, user.key, now)
    with accounts.account_lock(acc.id):
        free = accounts.free_pool(session, acc.id)
        if kind == "withdrawal" and cents > free.cash_cents:
            raise bad_request("not_enough_cash", f"You have {money(free.cash_cents)} of free cash to cash out.")
        wait = timedelta(seconds=0 if instant else get_settings().pretend_ach_seconds)
        t = Transfer(user_key=user.key, account_id=acc.id, kind=kind, usd_cents=cents, status="pending",
                     created_at=now, completes_at=now + wait)
        session.add(t)
        session.flush()
        if kind == "withdrawal":
            free.cash_cents -= cents
            assert link_row is not None
            ledger.add_entry(session, user_key=user.key, account_id=acc.id, kind="cash_out", now=now,
                             title=f"Cash out {money(cents)}", amount_cents=cents, ref_id=t.id,
                             detail=f"To {link_row.name} ••{link_row.last4} (pretend). Taken from your free cash "
                                    "at once; the pretend transfer takes about "
                                    f"{get_settings().pretend_ach_seconds} seconds.")
        elif instant:
            _complete(session, t, now)
        session.commit()
    return t


def _complete(session: Session, t: Transfer, now: datetime) -> None:
    t.status, t.completed_at = "completed", now
    link_row = session.get(BankLink, t.user_key)
    bank = f"{link_row.name} ••{link_row.last4}" if link_row else "your pretend bank"
    if t.kind == "withdrawal":
        ledger.add_inbox(session, user_key=t.user_key, kind="transfer_done", now=now,
                         title=f"Your {money(t.usd_cents)} cash-out arrived",
                         body=f"Sent to {bank}. Pretend money: no real bank was involved.")
        return
    acc = accounts.current_account(session, t.user_key, now)  # the open one, if the user reset meanwhile
    t.account_id = acc.id  # counted as cash in where it landed (P&L and loss limits)
    accounts.free_pool(session, acc.id).cash_cents += t.usd_cents
    how = "with a card (pretend)" if t.kind == "card" else f"from {bank}"
    detail = "Paper cash." if t.kind == "paper" else f"Added {how}. Pretend money only."
    ledger.add_entry(session, user_key=t.user_key, account_id=acc.id, kind="cash_in", now=now,
                     title=f"Added {money(t.usd_cents)}", detail=detail, amount_cents=t.usd_cents, ref_id=t.id)
    if t.kind == "deposit":
        ledger.add_inbox(session, user_key=t.user_key, kind="transfer_done", now=now,
                         title=f"Your {money(t.usd_cents)} deposit arrived", body=f"From {bank}. Pretend money only.")


def finish_pending(session: Session, now: datetime, *, force: bool = False, user_key: str | None = None) -> int:
    """Completes pending transfers that are due (all of them with force=True, for /dev/finish-transfers).
    Returns how many. Commits each one inside its account lock."""
    q = select(Transfer).where(Transfer.status == "pending")
    if not force:
        q = q.where(Transfer.completes_at <= now)
    if user_key is not None:
        q = q.where(Transfer.user_key == user_key)
    done = 0
    for t in list(session.scalars(q.order_by(Transfer.created_at))):
        acc = accounts.current_account(session, t.user_key, now)
        with accounts.account_lock(acc.id):
            session.refresh(t)
            session.refresh(acc)
            if t.status != "pending" or acc.status != "open":  # done by another run, or reset meanwhile (next run)
                continue
            _complete(session, t, now)
            session.commit()
        done += 1
    return done


scheduler.register("bank_transfers", 30, finish_pending)
