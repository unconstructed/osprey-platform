from typing import Any

from fastapi import APIRouter, Query
from sqlalchemy import and_, or_, select

from .. import pretend
from ..auth import CurrentUser, Db
from ..errors import not_found
from ..models import Fill, LedgerEntry

router = APIRouter()


@router.get("/activity")
def activity(db: Db, user: CurrentUser, limit: int = Query(50, ge=1, le=200),
             before: str | None = None) -> list[dict[str, Any]]:
    """Newest first; `before` (the id of the last entry you have) pages back."""
    q = select(LedgerEntry).where(LedgerEntry.user_key == user.key)
    start = pretend.since(db, user.key)
    if start is not None:
        q = q.where(LedgerEntry.at >= start)
    if before is not None:
        last = db.scalars(q.where(LedgerEntry.id == before)).first()
        if last is None:
            raise not_found("We couldn't find where that list left off.")
        q = q.where(or_(LedgerEntry.at < last.at, and_(LedgerEntry.at == last.at, LedgerEntry.seq < last.seq)))
    entries = list(db.scalars(q.order_by(LedgerEntry.at.desc(), LedgerEntry.seq.desc()).limit(limit)))
    ids = [e.fill_id for e in entries if e.fill_id]
    fills = {f.id: f for f in db.scalars(select(Fill).where(Fill.id.in_(ids)))} if ids else {}
    return [e.to_json(fills.get(e.fill_id) if e.fill_id else None) for e in entries]
