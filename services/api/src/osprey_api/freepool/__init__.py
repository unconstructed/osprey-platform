"""The free pool: rules and recurring buys. Shared helpers for the two tools."""

from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import ledger
from ..models import Approval, RealSwap
from ..realcrypto import swaps as real_swaps

MODES = ("auto", "approve")


def dollars(cents: int) -> str:
    """$25 for whole dollars, else $25.50."""
    return f"${cents // 100:,}" if cents % 100 == 0 else f"${cents / 100:,.2f}"


def has_pending(session: Session, user_key: str, source: str, source_id: str) -> bool:
    """True while a trade from this rule or recurring buy waits for the user's OK, or (the real book) is on its way
    to Base."""
    return session.scalars(select(Approval.id).where(
        Approval.user_key == user_key, Approval.source == source, Approval.source_id == source_id,
        Approval.status.in_(("pending", "sending")))).first() is not None or session.scalars(select(RealSwap.id).where(
            RealSwap.user_key == user_key, RealSwap.source == source, RealSwap.source_id == source_id,
            RealSwap.status.in_(real_swaps.ACTIVE))).first() is not None


def cancel_pending(session: Session, user_key: str, source: str, source_id: str, now: datetime, reason: str) -> int:
    """Marks this tool's pending approvals skipped (when it is deleted or turned off). Returns how many."""
    rows = list(session.scalars(select(Approval).where(
        Approval.user_key == user_key, Approval.source == source, Approval.source_id == source_id,
        Approval.status == "pending")))
    for a in rows:
        a.status, a.decided_at, a.status_reason = "skipped", now, reason
        ledger.close_approval_message(session, a.id, a.status)
    return len(rows)
