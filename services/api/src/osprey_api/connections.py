"""A customer's own Alpaca paper account, connected with Alpaca's sign-in (OAuth): start, finish, status, disconnect.

The token is encrypted with BROKER_TOKEN_KEY before it is stored and never leaves the server (not to the app, not in
a log). A customer with a connected account trades in it; without one, Demo stocks use Osprey's own (stocks.py).
"""

import base64
import hashlib
import secrets
from datetime import datetime, timedelta
from typing import Any, Protocol

from cryptography.fernet import Fernet, InvalidToken  # installed with pyjwt[crypto]
from sqlalchemy import delete
from sqlalchemy.orm import Session

from . import accounts, ledger, realmoney, stocks
from .broker import Broker
from .config import get_settings
from .errors import ApiError
from .models import BrokerConnection, BrokerSignIn, iso

SIGN_IN_MINUTES = 15
OFF = "Connecting your own Alpaca account isn't set up on this server yet."


class OAuth(Protocol):
    def authorize_url(self, state: str) -> str: ...

    def exchange(self, code: str) -> str: ...

    def broker(self, token: str) -> Broker: ...


_oauth: OAuth | None = None


def get_oauth() -> OAuth | None:
    return _oauth


def set_oauth(o: OAuth | None) -> None:
    global _oauth
    _oauth = o


def _box() -> Fernet:
    key = get_settings().broker_token_key
    if not key:
        raise ApiError(503, "connect_off", OFF)
    return Fernet(base64.urlsafe_b64encode(hashlib.sha256(key.encode()).digest()))


def _require() -> OAuth:
    if _oauth is None or not get_settings().broker_token_key:
        raise ApiError(503, "connect_off", OFF)
    return _oauth


def status(session: Session, user_key: str) -> dict[str, Any]:
    c = session.get(BrokerConnection, user_key)
    return {"available": _oauth is not None and bool(get_settings().broker_token_key),
            "connected": c is not None, "connectedAt": iso(c.connected_at) if c else None}


def start(session: Session, user_key: str, now: datetime) -> str:
    """The address of Alpaca's sign-in page for this customer (paper accounts only)."""
    oauth = _require()
    session.execute(delete(BrokerSignIn).where(BrokerSignIn.created_at < now - timedelta(minutes=SIGN_IN_MINUTES)))
    state = secrets.token_urlsafe(32)
    session.add(BrokerSignIn(state=state, user_key=user_key, created_at=now))
    session.commit()
    return oauth.authorize_url(state)


def finish(session: Session, state: str, code: str, now: datetime) -> None:
    """Alpaca sent the customer back: check `state`, swap the code for a token, check it works, keep it encrypted."""
    oauth = _require()
    sign_in = session.get(BrokerSignIn, state)
    if sign_in is None or now - sign_in.created_at > timedelta(minutes=SIGN_IN_MINUTES):
        raise ApiError(400, "bad_sign_in", "That sign-in is old or not ours. Start again from Osprey.")
    session.delete(sign_in)
    session.commit()
    token = oauth.exchange(code)
    oauth.broker(token).account()  # a token that can't read its account isn't kept
    c = session.get(BrokerConnection, sign_in.user_key) or BrokerConnection(user_key=sign_in.user_key)
    c.broker, c.token_enc, c.connected_at = "alpaca", _box().encrypt(token.encode()).decode(), now
    session.add(c)
    goes = ("Used for your stock orders when real money is off." if realmoney.is_on(session, sign_in.user_key)
            else "Your stock orders now go to your own paper account.")
    ledger.add_entry(session, user_key=sign_in.user_key, kind="broker_connected", now=now,
                     title="Connected your own Alpaca paper account", detail=goes)
    session.commit()
    stocks.get_stocks().forget_holdings(stocks.cache_key("own", sign_in.user_key))


def disconnect(session: Session, user_key: str, now: datetime) -> None:
    """Deletes the connection. Stock mixes running in that account stop (stockmix.stop_own) and its orders not final
    yet are no longer followed (stocks.untrack_own): a new connection may be another paper account, where their books
    and orders mean nothing. Nothing is sold."""
    from . import stockmix

    c = session.get(BrokerConnection, user_key)
    if c is None:
        return
    with accounts.account_lock(stocks.lock_key(stocks.cache_key("own", user_key))):
        session.delete(c)
        after = ("Your stock orders still use real money while it is on." if realmoney.is_on(session, user_key)
                 else "Demo stocks use Osprey's own paper account again.")
        ledger.add_entry(session, user_key=user_key, kind="broker_disconnected", now=now,
                         title="Disconnected your Alpaca paper account",
                         detail=f"Osprey no longer has access to it. {after} To take the access away at Alpaca too, "
                                "remove Osprey in Alpaca's dashboard.")
        stockmix.stop_own(session, user_key, now)
        stocks.untrack_own(session, user_key, now)
        session.commit()


def connected(session: Session, user_key: str) -> bool:
    """Whether the customer has connected their own account (it may still need a new sign-in: own_broker)."""
    return session.get(BrokerConnection, user_key) is not None


def own_broker(session: Session, user_key: str) -> Broker | None:
    """The customer's own connected account, or None."""
    c = session.get(BrokerConnection, user_key)
    if c is None or _oauth is None:
        return None
    try:
        token = _box().decrypt(c.token_enc.encode()).decode()
    except (InvalidToken, ApiError):
        return None  # the key changed: they connect again
    return _oauth.broker(token)
