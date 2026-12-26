"""A customer's own Alpaca accounts, connected with Alpaca's sign-in (OAuth): start, finish, status, disconnect.

- Paper (BrokerConnection): anyone. A customer with a connected paper account trades in it; without one, Demo stocks
  use Osprey's own (stocks.py).
- Live (LiveBrokerConnection; owner, 2026-12-20): invited customers only (realmoney.invited). Alpaca's sign-in is
  asked for a live account (env=live), and the token only ever reaches api.alpaca.markets for that customer's own
  real-money orders, owner "real" (realmoney.py: the switch and the caps). Connecting another live account, or
  disconnecting, turns real money off first (its mixes, rules and recurring buys stop; nothing is sold).

Each token is encrypted with BROKER_TOKEN_KEY before it is stored and never leaves the server (not to the app, not in
a log). Alpaca sends every sign-in back to one address; the sign-in's `state` says whose it was and, starting with
LIVE, that it was a live one.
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
from .alpaca import AlpacaBroker, key_headers
from .broker import Broker
from .config import get_settings
from .errors import ApiError, not_found
from .models import BrokerConnection, BrokerSignIn, LiveBrokerConnection, iso

SIGN_IN_MINUTES = 15
OFF = "Connecting your own Alpaca account isn't set up on this server yet."
LIVE = "live-"  # a live sign-in's state starts with it (the whole state is the row's key, so it can't be changed)


class OAuth(Protocol):
    def authorize_url(self, state: str, live: bool = False) -> str: ...

    def exchange(self, code: str) -> str: ...

    def broker(self, token: str) -> Broker: ...

    def live_broker(self, token: str) -> Broker: ...


_oauth: OAuth | None = None
# Each invited customer's live broker, made once per stored token, so realmoney.check_send can tell it is the one it
# looked up (and is_live can tell it is a live one): user_key -> (token_enc, broker).
_live: dict[str, tuple[str, Broker]] = {}


def get_oauth() -> OAuth | None:
    return _oauth


def set_oauth(o: OAuth | None) -> None:
    global _oauth
    _oauth = o
    _live.clear()


def available() -> bool:
    """Alpaca's sign-in and the token key are set up on this server."""
    return _oauth is not None and bool(get_settings().broker_token_key)


def box() -> Fernet:
    """Encrypts what a broker gives us to keep (here and in brokerlinks.py)."""
    key = get_settings().broker_token_key
    if not key:
        raise ApiError(503, "connect_off", OFF)
    return Fernet(base64.urlsafe_b64encode(hashlib.sha256(key.encode()).digest()))


def _require() -> OAuth:
    if _oauth is None or not get_settings().broker_token_key:
        raise ApiError(503, "connect_off", OFF)
    return _oauth


def owner_paper(user_key: str) -> bool:
    """The owner's paper account ("paper:" + REAL_MONEY_PRIVY_DID) with the owner's own paper key on the server
    (OWNER_PAPER_KEY_ID; owner, 2026-12-24): it counts as connected, through that key, with no sign-in. Anyone else's
    paper account still connects only with Alpaca's sign-in."""
    s, did = get_settings(), realmoney.owner_did()
    if did is None or not (s.owner_paper_key_id and s.owner_paper_secret_key):
        return False
    return user_key == accounts.PAPER_PREFIX + did


_owner_paper_broker: tuple[str, Broker] | None = None


def _owner_paper_account() -> Broker:
    """The owner's paper account through the owner's paper key (one client, made again if the key changes)."""
    global _owner_paper_broker
    s = get_settings()
    if _owner_paper_broker is None or _owner_paper_broker[0] != s.owner_paper_key_id:
        _owner_paper_broker = (s.owner_paper_key_id,
                               AlpacaBroker(key_headers(s.owner_paper_key_id, s.owner_paper_secret_key)))
    return _owner_paper_broker[1]


def status(session: Session, user_key: str) -> dict[str, Any]:
    c = session.get(BrokerConnection, user_key)
    return {"available": available() or owner_paper(user_key), "connected": c is not None or owner_paper(user_key),
            "connectedAt": iso(c.connected_at) if c else None, "byKey": c is None and owner_paper(user_key),
            "live": live_status(session, user_key)}


def live_status(session: Session, user_key: str) -> dict[str, Any]:
    """The live connection, for an invited customer with it set up on the server; anyone else: {available: false},
    nothing more."""
    if not realmoney.allowed_by_connection(user_key):
        return {"available": False}
    c = session.get(LiveBrokerConnection, user_key)
    return {"available": True, "connected": c is not None, "connectedAt": iso(c.connected_at) if c else None}


def start(session: Session, user_key: str, now: datetime, live: bool = False) -> str:
    """The address of Alpaca's sign-in page for this customer: a paper account, or with `live` (invited customers
    only; anyone else 404, as for a path that doesn't exist) a live one."""
    oauth = _require()
    if live and not realmoney.allowed_by_connection(user_key):
        raise not_found()
    if not live:
        stocks.check_paper(user_key)  # a paper account belongs to the person's paper account in Osprey
    session.execute(delete(BrokerSignIn).where(BrokerSignIn.created_at < now - timedelta(minutes=SIGN_IN_MINUTES)))
    state = (LIVE if live else "") + secrets.token_urlsafe(32)
    session.add(BrokerSignIn(state=state, user_key=user_key, created_at=now))
    session.commit()
    return oauth.authorize_url(state, live=True) if live else oauth.authorize_url(state)


def finish(session: Session, state: str, code: str, now: datetime) -> bool:
    """Alpaca sent the customer back: check `state`, swap the code for a token, check it works, keep it encrypted.
    Returns whether it was a live account."""
    oauth = _require()
    sign_in = session.get(BrokerSignIn, state)
    if sign_in is None or now - sign_in.created_at > timedelta(minutes=SIGN_IN_MINUTES):
        raise ApiError(400, "bad_sign_in", "That sign-in is old or not ours. Start again from Osprey.")
    session.delete(sign_in)
    session.commit()
    if state.startswith(LIVE):
        if not realmoney.allowed_by_connection(sign_in.user_key):  # taken off the invite list since it started
            raise ApiError(403, "real_money_not_allowed", "Real money isn't available for this account.")
        _finish_live(session, sign_in.user_key, oauth.exchange(code), now)
        return True
    token = oauth.exchange(code)
    oauth.broker(token).account()  # a token that can't read its account isn't kept
    c = session.get(BrokerConnection, sign_in.user_key) or BrokerConnection(user_key=sign_in.user_key)
    c.broker, c.token_enc, c.connected_at = "alpaca", box().encrypt(token.encode()).decode(), now
    session.add(c)
    goes = ("Used for your stock orders when real money is off." if realmoney.is_on(session, sign_in.user_key)
            else "Your stock orders now go to your own paper account.")
    ledger.add_entry(session, user_key=sign_in.user_key, kind="broker_connected", now=now,
                     title="Connected your own Alpaca paper account", detail=goes)
    session.commit()
    stocks.get_stocks().forget_holdings(stocks.cache_key("own", sign_in.user_key))
    return False


def _finish_live(session: Session, user_key: str, token: str, now: datetime) -> None:
    """Keeps an invited customer's live connection. The token must read a live account (a paper token can't), so a
    paper account is never stored as the real-money one. Real money stays off (or is turned off, if another live
    account was connected: its mixes, rules and recurring buys stop, nothing is sold) until they turn it on."""
    from .brokerlinks import stock_home

    oauth = _require()
    oauth.live_broker(token).account()
    with accounts.account_lock(stocks.lock_key(stocks.cache_key(realmoney.OWNER, user_key))):
        if not stock_home(session, user_key):  # else real money is at the broker they picked, not here
            realmoney.turn_off(session, user_key, now, "You connected another real-money account")
        c = session.get(LiveBrokerConnection, user_key) or LiveBrokerConnection(user_key=user_key)
        c.token_enc, c.connected_at = box().encrypt(token.encode()).decode(), now
        session.add(c)
        most, total = realmoney.caps_cents(session, user_key)
        ledger.add_entry(session, user_key=user_key, kind="broker_connected", now=now,
                         title="Connected your real-money Alpaca account",
                         detail="Real money stays off until you turn it on in Account and type REAL MONEY. Then your "
                                f"stock orders use this account, capped at {realmoney.dollars(most)} a trade and "
                                f"{realmoney.dollars(total)} in stocks.")
        session.commit()
    _live.pop(user_key, None)
    stocks.get_stocks().forget_holdings(stocks.cache_key(realmoney.OWNER, user_key))


def disconnect(session: Session, user_key: str, now: datetime) -> None:
    """Deletes the connection. Stock mixes running in that account stop (stockmix.stop_own) and its orders not final
    yet are no longer followed (stocks.untrack_own): a new connection may be another paper account, where their books
    and orders mean nothing. Nothing is sold."""
    from . import stockmix

    c = session.get(BrokerConnection, user_key)
    if c is None and owner_paper(user_key):  # connected by the box's key: nothing here to take away
        raise ApiError(409, "connected_by_key", "This paper account uses your paper key on the server. To disconnect "
                                                "it, remove OWNER_PAPER_KEY_ID from the box's .env and run the "
                                                "update.")
    if c is None:
        return
    with accounts.account_lock(stocks.lock_key(stocks.cache_key("own", user_key))):
        session.delete(c)
        ledger.add_entry(session, user_key=user_key, kind="broker_disconnected", now=now,
                         title="Disconnected your Alpaca paper account",
                         detail="Osprey no longer has access to it. Nothing was sold. To take the access away at "
                                "Alpaca too, remove Osprey in Alpaca's dashboard.")
        stockmix.stop_own(session, user_key, now)
        stocks.untrack_own(session, user_key, now)
        session.commit()


def disconnect_live(session: Session, user_key: str, now: datetime) -> None:
    """Deletes the live connection and turns real money off first: its mixes, rules and recurring buys stop, what
    waits for an OK is skipped, and its orders not final yet are no longer followed (stocks.untrack_real). Nothing is
    sold; orders already sent still go through at Alpaca."""
    from .brokerlinks import stock_home

    c = session.get(LiveBrokerConnection, user_key)
    if c is None:
        return
    with accounts.account_lock(stocks.lock_key(stocks.cache_key(realmoney.OWNER, user_key))):
        elsewhere = stock_home(session, user_key)  # real money is at the broker they picked, not here
        if not elsewhere:
            realmoney.turn_off(session, user_key, now, "You disconnected your real-money account")
            stocks.untrack_real(session, user_key, now)
        session.delete(c)
        ledger.add_entry(session, user_key=user_key, kind="broker_disconnected", now=now,
                         title="Disconnected your real-money Alpaca account",
                         detail="Osprey no longer has access to it" + ("" if elsewhere else ", and real money is off")
                                + ". Orders already sent still "
                                "go through at Alpaca, and your shares stay there. To take the access away at Alpaca "
                                "too, remove Osprey in Alpaca's dashboard.")
        session.commit()
    _live.pop(user_key, None)


def live_connected(session: Session, user_key: str) -> bool:
    return session.get(LiveBrokerConnection, user_key) is not None


def live_broker(session: Session, user_key: str) -> Broker | None:
    """The customer's own live account (realmoney.broker; check allowed first), or None: not connected, sign-in not
    set up, or the token can't be read (the key changed: they connect again). The same object while the token is."""
    c = session.get(LiveBrokerConnection, user_key)
    if c is None or _oauth is None:
        _live.pop(user_key, None)
        return None
    kept = _live.get(user_key)
    if kept is not None and kept[0] == c.token_enc:
        return kept[1]
    try:
        token = box().decrypt(c.token_enc.encode()).decode()
    except (InvalidToken, ApiError):
        return None
    b = _oauth.live_broker(token)
    _live[user_key] = (c.token_enc, b)
    return b


def is_live_broker(b: Broker) -> bool:
    """Whether `b` is a customer's live broker made here (realmoney.is_live)."""
    return any(b is kept for _, kept in list(_live.values()))


def connected(session: Session, user_key: str) -> bool:
    """Whether the customer has connected their own account (it may still need a new sign-in: own_broker)."""
    return owner_paper(user_key) or session.get(BrokerConnection, user_key) is not None


def own_broker(session: Session, user_key: str) -> Broker | None:
    """The customer's own connected account, or None."""
    if owner_paper(user_key):
        return _owner_paper_account()
    c = session.get(BrokerConnection, user_key)
    if c is None or _oauth is None:
        return None
    try:
        token = box().decrypt(c.token_enc.encode()).decode()
    except (InvalidToken, ApiError):
        return None  # the key changed: they connect again
    return _oauth.broker(token)
