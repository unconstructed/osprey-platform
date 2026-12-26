"""A customer's own broker, connected through SnapTrade (owner, 2026-12-26: "customers who have a broker will connect
through snaptrade"): connect, see the accounts with their cash and holdings, disconnect. No order is sent from here yet.

- Who (`allowed`): with SnapTrade's keys and BROKER_TOKEN_KEY on the server, the owner alone (REAL_MONEY_PRIVY_DID);
  every logged-in customer only once SNAPTRADE_FOR=all, as each connected customer costs money. Never a device user or
  a paper account: these are real accounts.
- Each person gets a SnapTrade user of their own under a random name, so SnapTrade never learns who they are at Osprey.
  Its secret is encrypted (connections.box) and never leaves the server.
- Only brokers SnapTrade can trade at, from its live list, that are also in NAMES.
"""

import logging
import threading
import uuid
from datetime import datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any

from cryptography.fernet import InvalidToken
from sqlalchemy import select
from sqlalchemy.orm import Session

from . import accounts, ledger, realmoney
from .broker import BrokerError
from .config import get_settings
from .connections import box
from .errors import ApiError, bad_request, not_found
from .models import LinkedBroker, SnapTradeUser, iso
from .snaptrade import SnapTrade, SnapUser

log = logging.getLogger(__name__)

# The US brokers SnapTrade can trade at with no approval of the broker's own (docs.snaptrade.com, Broker access guide,
# 2026-12-26), by their name in SnapTrade's list as letters and digits only -> the name we show.
NAMES = {"coinbase": "Coinbase", "kraken": "Kraken", "webull": "Webull", "webullus": "Webull", "webullusa": "Webull",
         "public": "Public", "publiccom": "Public", "etrade": "E*TRADE", "tastytrade": "tastytrade",
         "moomoo": "Moomoo"}
# What is worth its units times its price.
PRICED = {"stock", "adr", "cef", "etf", "mutualfund", "preferred_stock", "crypto", "tokenized_asset"}
LIST_FOR = timedelta(hours=1)  # SnapTrade's list of brokers is asked again after this
MONEY_FOR = timedelta(seconds=60)  # and an account's cash and holdings after this
LOADING_FOR = timedelta(seconds=10)  # sooner while one hasn't loaded: a new connection takes a moment

_snap: SnapTrade | None = None
_brokers: tuple[datetime, dict[str, str]] | None = None  # slug -> name
_seen: dict[str, tuple[datetime, frozenset[str], dict[str, list[dict[str, Any]]]]] = {}  # user -> accounts by link
_guard = threading.Lock()


def set_snaptrade(s: SnapTrade | None) -> None:
    global _snap, _brokers
    _snap, _brokers = s, None
    _seen.clear()


def allowed(user_key: str) -> bool:
    s = get_settings()
    if _snap is None or not s.broker_token_key or not user_key.startswith("privy:" + realmoney.DID_PREFIX):
        return False
    return realmoney.is_owner(user_key) or s.snaptrade_for.lower() == "all"


def _require(user_key: str) -> SnapTrade:
    if _snap is None or not allowed(user_key):
        raise not_found()
    return _snap


def _unreachable(e: BrokerError) -> ApiError:
    return ApiError(502, "broker_unreachable", e.message)


def _plain(text: Any) -> str:
    return "".join(c for c in str(text or "").lower() if c.isalnum())


def _our_name(b: dict[str, Any]) -> str | None:
    words = [_plain(b.get(k)) for k in ("slug", "name", "display_name")]
    if any("canada" in w for w in words) or words[0].endswith("ca"):
        return None
    return next((NAMES[w] for w in words if w in NAMES), None)


def brokers(snap: SnapTrade, now: datetime) -> dict[str, str]:
    """The brokers offered now: slug -> name, by name."""
    global _brokers
    with _guard:
        if _brokers is None or now - _brokers[0] > LIST_FOR:
            found = {str(b["slug"]): name for b in snap.brokerages()
                     if b.get("enabled") and b.get("allows_trading") and not b.get("maintenance_mode")
                     and (name := _our_name(b))}
            _brokers = now, dict(sorted(found.items(), key=lambda i: i[1].lower()))
        return _brokers[1]


def _user(session: Session, user_key: str) -> SnapUser | None:
    row = session.get(SnapTradeUser, user_key)
    if row is None:
        return None
    try:
        return SnapUser(row.snap_id, box().decrypt(row.secret_enc.encode()).decode())
    except InvalidToken:  # the key changed: they connect again (connect makes a new user)
        return None


def _money(value: Any) -> Decimal:
    try:
        d = Decimal(str(value if value is not None else 0))
    except InvalidOperation:
        return Decimal(0)
    return d if d.is_finite() else Decimal(0)


def _value(p: dict[str, Any]) -> float | None:
    """A holding's worth in dollars, or None when it can't be told: no price, another currency, or a future, a stock
    award and the like (units times price isn't what those are worth)."""
    what = p.get("instrument") or {}
    if p.get("price") is None or (p.get("currency") or "USD") not in ("USD", "USDC"):
        return None
    if what.get("kind") == "option":  # priced a share; a contract is usually 100
        each = _money(what.get("multiplier"))
        if not each:
            return None
    elif what.get("kind") in PRICED:
        each = Decimal(1)
    else:
        return None
    return float(round(_money(p.get("units")) * _money(p["price"]) * each, 2))


def _account(snap: SnapTrade, user: SnapUser, a: dict[str, Any]) -> dict[str, Any]:
    """One account: USDC counts as cash; its worth is the broker's own figure, else cash plus holdings, or None
    when some of it can't be told in dollars. `loaded` is false while SnapTrade can't give the money yet."""
    out: dict[str, Any] = {"id": a["id"], "name": a.get("display_name") or a.get("raw_type") or "Account",
                           "number": a.get("masked_account_number"), "loaded": False, "cash": 0.0, "total": 0.0,
                           "holdings": []}
    try:
        balance, positions = snap.balances(user, a["id"]), snap.positions(user, a["id"])
    except BrokerError:
        return out
    cash = {c["currency"]: _money(c["amount"]) for c in balance.get("cash") or []}
    usdc, held = cash.get("USDC", Decimal(0)), list[dict[str, Any]]()
    for p in positions:
        what = p.get("instrument") or {}
        symbol = str(what.get("raw_symbol") or what.get("symbol") or "?")
        units = _money(p.get("units"))
        if symbol.split("-")[0] == "USDC":
            usdc = max(usdc, units)  # some brokers list it both ways
        elif units and not p.get("cash_equivalent"):  # a cash fund is in the cash already
            held.append({"symbol": symbol, "name": what.get("description") or symbol, "units": float(units),
                         "value": _value(p)})
    held.sort(key=lambda h: -(h["value"] or 0))
    dollars = cash.get("USD", Decimal(0)) + usdc
    net = balance.get("net_value") or {}
    total: Decimal | None = None
    if net.get("currency") == "USD" and net.get("amount") is not None:
        total = _money(net["amount"])
    elif all(h["value"] is not None for h in held) and not any(v for c, v in cash.items() if c not in ("USD", "USDC")):
        total = dollars + sum((_money(h["value"]) for h in held), Decimal(0))
    return out | {"loaded": True, "cash": float(round(dollars, 2)),
                  "total": None if total is None else float(round(total, 2)), "holdings": held}


def _accounts(snap: SnapTrade, user: SnapUser, user_key: str, ids: frozenset[str],
              now: datetime) -> dict[str, list[dict[str, Any]]]:
    kept = _seen.get(user_key)
    if kept is not None and kept[1] == ids:
        loaded = all(a["loaded"] for link in kept[2].values() for a in link) and all(kept[2].values())
        if now - kept[0] < (MONEY_FOR if loaded else LOADING_FOR):
            return kept[2]
    out: dict[str, list[dict[str, Any]]] = {}
    for i in ids:
        try:
            listed = snap.accounts(user, i)
        except BrokerError:
            listed = []
        out[i] = [_account(snap, user, a) for a in listed if a.get("status") not in ("closed", "archived")]
    _seen[user_key] = now, ids, out
    return out


def status(session: Session, user_key: str, now: datetime) -> dict[str, Any]:
    """What Account shows. Anyone not allowed: {available: false}, nothing more."""
    if not allowed(user_key):
        return {"available": False}
    snap, user = _require(user_key), _user(session, user_key)
    try:
        offered = brokers(snap, now)
        links = snap.connections(user) if user else []
    except BrokerError as e:
        raise _unreachable(e) from None
    names = {str(c["id"]): _our_name(c["brokerage"]) or str(c["brokerage"].get("display_name") or "Your broker")
             for c in links}
    since = _record(session, user_key, names, now)
    names = {i: names[i] for i in since}
    money = _accounts(snap, user, user_key, frozenset(names), now) if user and names else {}
    return {"available": True,
            "brokers": [{"id": slug, "name": name} for slug, name in offered.items()],
            "links": [{"id": i, "broker": str(c["brokerage"]["slug"]), "name": names[i],
                       "connectedAt": iso(since[i]), "working": not c.get("disabled"),
                       "canTrade": c.get("type") == "trade", "accounts": money.get(i, [])}
                      for c in links for i in [str(c["id"])] if i in names]}


def _record(session: Session, user_key: str, names: dict[str, str], now: datetime) -> dict[str, datetime]:
    """Keeps linked_brokers as SnapTrade has it (the connect page doesn't tell us; the next look does), with a line in
    Activity for each new one. Returns when each was connected, without those disconnected here."""
    with accounts.account_lock("links:" + user_key):
        rows = {r.id: r for r in session.scalars(select(LinkedBroker).where(LinkedBroker.user_key == user_key))}
        for i, name in names.items():
            if i not in rows:
                rows[i] = LinkedBroker(id=i, user_key=user_key, broker=name, connected_at=now,
                                       removed=False)
                session.add(rows[i])
                ledger.add_entry(session, user_key=user_key, kind="broker_connected", now=now,
                                 title=f"Connected your {name} account",
                                 detail="Osprey can see its cash and holdings. It doesn't trade there yet.")
        for i in rows.keys() - names.keys():
            session.delete(rows[i])
        session.commit()
        return {i: rows[i].connected_at for i in names if not rows[i].removed}


def connect(session: Session, user_key: str, broker: str, reconnect: str | None, now: datetime) -> str:
    """The address of SnapTrade's connect page for one broker (`reconnect`: a connection that stopped working)."""
    snap = _require(user_key)
    try:
        if broker not in brokers(snap, now):
            raise bad_request("unknown_broker", "Osprey can't connect that broker right now.")
        with accounts.account_lock("links:" + user_key):  # two taps never make two users
            user = _user(session, user_key) or _new_user(session, snap, user_key, now)
        return snap.connect_url(user, broker, reconnect)
    except BrokerError as e:
        raise _unreachable(e) from None


def _new_user(session: Session, snap: SnapTrade, user_key: str, now: datetime) -> SnapUser:
    old = session.get(SnapTradeUser, user_key)
    if old is not None:  # its secret can't be read any more: SnapTrade forgets it and its connections
        try:
            snap.delete_user(old.snap_id)
        except BrokerError as e:
            if not 400 <= e.status < 500:  # else SnapTrade doesn't know it any more
                raise
        session.delete(old)
        session.flush()
    user = snap.register(str(uuid.uuid4()))
    session.add(SnapTradeUser(user_key=user_key, snap_id=user.user_id, created_at=now,
                              secret_enc=box().encrypt(user.secret.encode()).decode()))
    session.commit()
    return user


def disconnect(session: Session, user_key: str, link_id: str, now: datetime) -> None:
    """SnapTrade forgets the connection and what it read there. Nothing is sold."""
    snap, user, row = _require(user_key), _user(session, user_key), session.get(LinkedBroker, link_id)
    if user is None or row is None or row.user_key != user_key or row.removed:
        raise not_found()
    try:
        snap.disconnect(user, link_id)
    except BrokerError as e:
        if e.status != 404:  # 404: already gone there
            raise _unreachable(e) from None
    with accounts.account_lock("links:" + user_key):
        row.removed = True
        ledger.add_entry(session, user_key=user_key, kind="broker_disconnected", now=now,
                         title=f"Disconnected your {row.broker} account",
                         detail="Osprey no longer has access to it. Nothing was sold.")
        session.commit()
    _seen.pop(user_key, None)
