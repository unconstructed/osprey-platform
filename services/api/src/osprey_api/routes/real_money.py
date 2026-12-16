"""Real money for crypto, the owner only (realcrypto/gate.py): its status and its switch. On the real book (the
X-Osprey-Book: real header)."""

from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel, Field

from ..auth import CurrentUser, Db
from ..clock import get_clock
from ..realcrypto import gate

router = APIRouter()


@router.get("/real-money")
def status(db: Db, user: CurrentUser) -> dict[str, Any]:
    """The owner's real book: the crypto switch, the caps and the coins. Anyone else: {allowed: false, crypto: null}
    (the owner without the header: allowed true, crypto null)."""
    out = gate.status_json(db, user)
    db.commit()  # the user row, on a first call
    return out


class CryptoBody(BaseModel):
    on: bool
    confirm: str | None = Field(default=None, max_length=40)  # turning on: exactly "REAL MONEY"


@router.post("/real-money/crypto")
def switch(body: CryptoBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    """Turns real money for crypto on (confirm "REAL MONEY", and the server's checks pass) or off. Anyone but the
    owner's real book: 404."""
    gate.switch(db, user, body.on, body.confirm, get_clock().now())
    return gate.status_json(db, user)
