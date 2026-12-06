"""Rules: the two templates (placeholder ranges), list, create, change (or pause), delete. A rule's `coins` sit
beside its `params`: one or more coins, each watched on its own."""

from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel

from ..auth import CurrentUser, Db
from ..clock import get_clock
from ..freepool import rules

router = APIRouter()


class RuleBody(BaseModel):
    template: str
    name: str | None = None
    coins: list[str] | None = None  # one or more; each watched on its own with the same settings
    params: dict[str, Any]
    mode: str = "approve"


class RulePatch(BaseModel):
    template: str | None = None
    name: str | None = None
    coins: list[str] | None = None
    params: dict[str, Any] | None = None
    mode: str | None = None
    status: str | None = None


@router.get("/rules/templates")
def templates() -> list[dict[str, Any]]:
    return rules.templates_json()


@router.get("/rules")
def list_rules(db: Db, user: CurrentUser) -> list[dict[str, Any]]:
    return [rules.to_json(db, r) for r in rules.list_for(db, user, get_clock().now())]


@router.post("/rules")
def create(body: RuleBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    rule = rules.create(db, user, get_clock().now(), template=body.template, name=body.name, coins=body.coins,
                        params=body.params, mode=body.mode)
    return rules.to_json(db, rule)


@router.patch("/rules/{rule_id}")
def change(rule_id: str, body: RulePatch, db: Db, user: CurrentUser) -> dict[str, Any]:
    rule = rules.update(db, user, rules.get_own(db, user, rule_id), get_clock().now(), template=body.template,
                        name=body.name, coins=body.coins, params=body.params, mode=body.mode,
                        status=body.status)
    return rules.to_json(db, rule)


@router.delete("/rules/{rule_id}")
def delete(rule_id: str, db: Db, user: CurrentUser) -> dict[str, bool]:
    rules.delete(db, user, rules.get_own(db, user, rule_id), get_clock().now())
    return {"ok": True}
