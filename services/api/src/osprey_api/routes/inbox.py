from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Query
from sqlalchemy import select, update

from ..auth import CurrentUser, Db
from ..errors import not_found
from ..models import InboxMessage

router = APIRouter()


def _list(db: Db, user_key: str, limit: int = 50, before: datetime | None = None) -> list[dict[str, Any]]:
    q = select(InboxMessage).where(InboxMessage.user_key == user_key)
    if before is not None:
        before = before if before.tzinfo else before.replace(tzinfo=UTC)
        q = q.where(InboxMessage.at < before)
    return [m.to_json() for m in db.scalars(q.order_by(InboxMessage.at.desc(), InboxMessage.seq.desc()).limit(limit))]


@router.get("/inbox")
def inbox(db: Db, user: CurrentUser, limit: int = Query(50, ge=1, le=200),
          before: datetime | None = None) -> list[dict[str, Any]]:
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
