"""The append-only ledger (Activity) and the inbox. Only add_entry writes the ledger; nothing updates or deletes.
real_sign_log (real money for crypto) is append-only the same way."""

from datetime import datetime

from sqlalchemy import event, select
from sqlalchemy.orm import Session

from .models import InboxMessage, LedgerEntry, RealSignLog

KINDS = frozenset({
    "trade", "blocked", "dropped", "approval_created", "approval_approved", "approval_skipped", "approval_expired",
    "cash_in", "cash_out", "subscription_started", "subscription_changed", "subscription_stopped", "rule_changed",
    "permission_granted", "permission_revoked", "permission_expired", "paused", "resumed",
    "limits_changed", "level_changed", "account_reset", "stock_order", "stock_buy", "stock_sell",
    "broker_connected", "broker_disconnected", "god_mode", "real_money",
    "chain_in", "chain_out",  # real money for crypto: coins that came into or left the wallet outside Osprey
})


class AppendOnlyError(Exception):
    pass


@event.listens_for(LedgerEntry, "before_update")
def _no_update(*_: object) -> None:
    raise AppendOnlyError("the ledger is append-only")


@event.listens_for(LedgerEntry, "before_delete")
def _no_delete(*_: object) -> None:
    raise AppendOnlyError("the ledger is append-only")


@event.listens_for(RealSignLog, "before_update")
def _no_sign_log_update(*_: object) -> None:
    raise AppendOnlyError("the sign log is append-only")


@event.listens_for(RealSignLog, "before_delete")
def _no_sign_log_delete(*_: object) -> None:
    raise AppendOnlyError("the sign log is append-only")


def add_entry(session: Session, *, user_key: str, kind: str, title: str, now: datetime, detail: str = "",
              account_id: str | None = None, why: str | None = None, fill_id: str | None = None,
              amount_cents: int | None = None, ref_id: str | None = None) -> LedgerEntry:
    if kind not in KINDS:
        raise ValueError(f"unknown ledger kind {kind!r}")
    e = LedgerEntry(user_key=user_key, kind=kind, title=title, detail=detail, at=now, account_id=account_id,
                    why=why, fill_id=fill_id, amount_cents=amount_cents, ref_id=ref_id)
    session.add(e)
    return e


def add_inbox(session: Session, *, user_key: str, kind: str, title: str, now: datetime, body: str = "",
              dedupe_key: str | None = None) -> InboxMessage | None:
    """Adds an in-app message. With `dedupe_key`, a second message with the same key is skipped (returns None)."""
    if dedupe_key is not None:
        session.flush()
        if session.query(InboxMessage.seq).filter_by(dedupe_key=dedupe_key).first():
            return None
    m = InboxMessage(user_key=user_key, kind=kind, title=title, body=body, at=now, dedupe_key=dedupe_key)
    session.add(m)
    return m


# An approval's "waiting for your OK" message, once the trade is decided: read, and its title says what happened.
HANDLED = {"approved": "You approved this trade", "skipped": "This trade wasn't made (skipped or cancelled)",
           "expired": "This trade expired before it was approved", "failed": "This trade couldn't be made"}


def approval_message_key(approval_id: str) -> str:
    """The dedupe key of an approval's "waiting for your OK" inbox message."""
    return f"approval:{approval_id}"


def close_approval_message(session: Session, approval_id: str, status: str) -> None:
    """Marks the approval's waiting message read and retitles it, so the inbox no longer says a trade waits."""
    key = approval_message_key(approval_id)
    m = session.scalars(select(InboxMessage).where(InboxMessage.dedupe_key == key)).first()
    if m is not None:
        m.read, m.kind, m.title = True, "approval_handled", HANDLED.get(status, m.title)
