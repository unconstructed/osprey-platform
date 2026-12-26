"""Real money for crypto: its status and its switch, for the owner and the invited customers. On their real book
(X-Osprey-Book: real, realcrypto/gate.py) or the book of their own Coinbase (coinbase, coinbase/gate.py)."""

from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel, Field

from .. import accounts
from ..auth import CurrentUser, Db
from ..clock import get_clock
from ..coinbase import gate as coinbase
from ..realcrypto import gate, reconcile

router = APIRouter()


def _status(db: Db, user: CurrentUser) -> dict[str, Any]:
    if accounts.is_coinbase(user.key):
        return coinbase.status_json(db, user)
    out = gate.status_json(db, user)
    if "realBook" in out:  # the app's dot on Crypto: what waits in either crypto book
        unread, asked = coinbase.waiting(db, user.key.removeprefix("privy:"))
        out["realBook"]["unread"] += unread
        out["realBook"]["approvals"] += asked
    return out


@router.get("/real-money")
def status(db: Db, user: CurrentUser) -> dict[str, Any]:
    """On a real book: the crypto switch, the caps and the coins. Off it: {allowed, crypto: null}."""
    if user.key.startswith(accounts.REAL_PREFIX):
        reconcile.asked(user.key, get_clock().now())
    out = _status(db, user)
    db.commit()  # the user row, on a first call
    return out


class CryptoBody(BaseModel):
    on: bool
    confirm: str | None = Field(default=None, max_length=40)  # turning on: exactly "REAL MONEY"


@router.post("/real-money/crypto")
def switch(body: CryptoBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    """Turns real money for crypto on (confirm "REAL MONEY", and the server's checks pass) or off. Off a real book:
    404."""
    of = coinbase if accounts.is_coinbase(user.key) else gate
    of.switch(db, user, body.on, body.confirm, get_clock().now())
    return _status(db, user)
