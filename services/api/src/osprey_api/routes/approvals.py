"""Approvals: list, approve, skip. A failed or late approve is a 400 with the reason (the approval is updated)."""

from typing import Any

from fastapi import APIRouter

from ..auth import CurrentUser, Db
from ..clock import get_clock
from ..errors import bad_request
from ..trading import approvals

router = APIRouter()


@router.get("/approvals")
def list_approvals(db: Db, user: CurrentUser, status: str | None = None, limit: int = 100) -> list[dict[str, Any]]:
    return [a.to_json() for a in approvals.list_approvals(db, user.key, status, min(max(limit, 1), 500))]


@router.post("/approvals/{approval_id}/approve")
def approve(approval_id: str, db: Db, user: CurrentUser) -> dict[str, Any]:
    r = approvals.approve(db, user.key, approval_id, get_clock().now())
    if r.fill is None:
        raise bad_request(r.code or "not_traded", r.reason or "Nothing was traded.")
    assert r.approval is not None
    return {"approval": r.approval.to_json(), "fill": r.fill.to_json()}


@router.post("/approvals/{approval_id}/skip")
def skip(approval_id: str, db: Db, user: CurrentUser) -> dict[str, Any]:
    return {"approval": approvals.skip(db, user.key, approval_id, get_clock().now()).to_json(), "fill": None}
