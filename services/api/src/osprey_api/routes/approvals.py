"""Approvals: list, approve, skip. A failed or late approve is a 400 with the reason (the approval is updated). On the
real book an approved trade is swapped on Base: the approval is 'sending' and the answer carries the swap."""

from typing import Any

from fastapi import APIRouter

from ..auth import CurrentUser, Db
from ..clock import get_clock
from ..errors import bad_request
from ..realcrypto import book as real_book
from ..trading import approvals

router = APIRouter()


@router.get("/approvals")
def list_approvals(db: Db, user: CurrentUser, status: str | None = None, limit: int = 100) -> list[dict[str, Any]]:
    return [a.to_json() for a in approvals.list_approvals(db, user.key, status, min(max(limit, 1), 500))]


@router.post("/approvals/{approval_id}/approve")
def approve(approval_id: str, db: Db, user: CurrentUser) -> dict[str, Any]:
    r = approvals.approve(db, user.key, approval_id, get_clock().now())
    if r.status == "sending" and r.swap is not None and r.approval is not None:  # the real book: on its way to Base
        return {"approval": r.approval.to_json(), "fill": None, "swap": real_book.to_json(r.swap)}
    if r.fill is None:
        raise bad_request(r.code or "not_traded", r.reason or "Nothing was traded.")
    assert r.approval is not None
    return {"approval": r.approval.to_json(), "fill": r.fill.to_json()}


@router.post("/approvals/{approval_id}/skip")
def skip(approval_id: str, db: Db, user: CurrentUser) -> dict[str, Any]:
    return {"approval": approvals.skip(db, user.key, approval_id, get_clock().now()).to_json(), "fill": None}
