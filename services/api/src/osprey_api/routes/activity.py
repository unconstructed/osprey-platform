from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Query
from sqlalchemy import select

from ..auth import CurrentUser, Db
from ..models import Fill, LedgerEntry

router = APIRouter()


@router.get("/activity")
def activity(db: Db, user: CurrentUser, limit: int = Query(50, ge=1, le=200),
             before: datetime | None = None) -> list[dict[str, Any]]:
    """Newest first; `before` (ISO time) pages back."""
    q = select(LedgerEntry).where(LedgerEntry.user_key == user.key)
    if before is not None:
        before = before if before.tzinfo else before.replace(tzinfo=UTC)
        q = q.where(LedgerEntry.at < before)
    entries = list(db.scalars(q.order_by(LedgerEntry.at.desc(), LedgerEntry.seq.desc()).limit(limit)))
    ids = [e.fill_id for e in entries if e.fill_id]
    fills = {f.id: f for f in db.scalars(select(Fill).where(Fill.id.in_(ids)))} if ids else {}
    return [e.to_json(fills.get(e.fill_id) if e.fill_id else None) for e in entries]
