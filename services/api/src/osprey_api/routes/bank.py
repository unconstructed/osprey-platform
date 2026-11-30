from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel, Field

from .. import bank
from ..auth import CurrentUser, Db
from ..clock import get_clock
from ..money import to_cents

router = APIRouter()


class LinkBody(BaseModel):
    name: str
    last4: str


class AmountBody(BaseModel):
    usd: float = Field(gt=0)


@router.get("/bank")
def get_bank(db: Db, user: CurrentUser) -> dict[str, Any]:
    return bank.bank_json(db, user.key)


@router.post("/bank/link")
def link(body: LinkBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    bank.link(db, user, body.name, body.last4, get_clock().now())
    db.commit()
    return bank.bank_json(db, user.key)


@router.delete("/bank/link")
def unlink(db: Db, user: CurrentUser) -> dict[str, Any]:
    bank.unlink(db, user)
    db.commit()
    return bank.bank_json(db, user.key)


def _move(kind: str, body: AmountBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    bank.transfer(db, user, kind, to_cents(body.usd), get_clock().now())
    return bank.bank_json(db, user.key)


@router.post("/bank/deposit")
def deposit(body: AmountBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    return _move("deposit", body, db, user)


@router.post("/bank/withdraw")
def withdraw(body: AmountBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    return _move("withdrawal", body, db, user)


@router.post("/bank/card")
def card(body: AmountBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    return _move("card", body, db, user)
