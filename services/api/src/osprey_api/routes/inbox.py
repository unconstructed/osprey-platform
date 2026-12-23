from typing import Any

from fastapi import APIRouter, Query
from sqlalchemy import and_, or_, select, update

from .. import pretend
from ..auth import CurrentUser, Db
from ..errors import not_found
from ..models import InboxMessage

router = APIRouter()


def _list(db: Db, user_key: str, limit: int = 50, before: str | None = None) -> list[dict[str, Any]]:
    """Newest first; `before` (the id of the last message you have) pages back."""
    q = select(InboxMessage).where(InboxMessage.user_key == user_key)
    start = pretend.since(db, user_key)
    if start is not None:
        q = q.where(InboxMessage.at >= start)
    if before is not None:
        last = db.scalars(q.where(InboxMessage.id == before)).first()
        if last is None:
            raise not_found("We couldn't find where that list left off.")
        q = q.where(or_(InboxMessage.at < last.at, and_(InboxMessage.at == last.at, InboxMessage.seq < last.seq)))
    return [m.to_json() for m in db.scalars(q.order_by(InboxMessage.at.desc(), InboxMessage.seq.desc()).limit(limit))]


@router.get("/inbox")
def inbox(db: Db, user: CurrentUser, limit: int = Query(50, ge=1, le=200),
          before: str | None = None) -> list[dict[str, Any]]:
    return _list(db, user.key, limit, before)


@router.post("/inbox/read-all")
def read_all(db: Db, user: CurrentUser) -> list[dict[str, Any]]:
    db.execute(update(InboxMessage).where(InboxMessage.user_key == user.key).values(read=True))
    db.commit()
    return _list(db, user.key)


@router.post("/inbox/{message_id}/read")
def read_one(message_id: str, db: Db, user: CurrentUser) -> list[dict[str, Any]]:
    m = db.scalars(select(InboxMessage).where(InboxMessage.id == message_id,
                                              InboxMessage.user_key == user.key)).first()
    if m is None:
        raise not_found("That message is gone.")
    m.read = True
    db.commit()
    return _list(db, user.key)
