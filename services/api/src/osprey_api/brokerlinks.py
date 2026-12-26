"""A customer's own broker, connected through SnapTrade (owner, 2026-12-26: "customers who have a broker will connect
through snaptrade"): connect, see the accounts with their cash and holdings, disconnect, and
pick the account their real-money stock orders go to (snapbroker.py sends them, behind real money's switch and caps:
realmoney.py).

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

from . import accounts, ledger, realmoney, snapbroker, stocks
from .broker import BrokerError
from .config import get_settings
from .connections import box
from .errors import ApiError, bad_request, not_found
from .models import LinkedBroker, SnapTradeUser, StockHome, iso
from .snapbroker import SnapBroker
from .snaptrade import SnapTrade, SnapUser

log = logging.getLogger(__name__)

# The US brokers SnapTrade can trade at with no approval of the broker's own (docs.snaptrade.com, Broker access guide,
# 2026-12-26), by their name in SnapTrade's list as letters and digits only -> the name we show.
NAMES = {"coinbase": "Coinbase", "kraken": "Kraken", "webull": "Webull", "webullus": "Webull", "webullusa": "Webull",
         "public": "Public", "publiccom": "Public", "etrade": "E*TRADE", "tastytrade": "tastytrade",
         "moomoo": "Moomoo"}
# Brokers where a real stock order, part shares included, went through (docs/stocks-plan.md). Customers may trade only
# at these; the owner, who does the trying, at any.
TRIED: frozenset[str] = frozenset()
# What is worth its units times its price.
PRICED = {"stock", "adr", "cef", "etf", "mutualfund", "preferred_stock", "crypto", "tokenized_asset"}
LIST_FOR = timedelta(hours=1)  # SnapTrade's list of brokers is asked again after this
MONEY_FOR = timedelta(seconds=60)  # and an account's cash and holdings after this
LOADING_FOR = timedelta(seconds=10)  # sooner while one hasn't loaded: a new connection takes a moment

_snap: SnapTrade | None = None
_brokers: tuple[datetime, dict[str, str]] | None = None  # slug -> name
_seen: dict[str, tuple[datetime, frozenset[str], dict[str, list[dict[str, Any]]]]] = {}  # user -> accounts by link
_homes: dict[str, tuple[tuple[str, str, str], SnapBroker]] = {}  # user -> the account orders go to
_guard = threading.Lock()


def set_snaptrade(s: SnapTrade | None) -> None:
    global _snap, _brokers
    _snap, _brokers = s, None
    _seen.clear()
    _homes.clear()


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
    home = session.get(StockHome, user_key)
    at = home.account_id if home else None
    return {"available": True,
            "brokers": [{"id": slug, "name": name, "trades": _trades(user_key, name)}
                        for slug, name in offered.items()],
            "links": [{"id": i, "broker": str(c["brokerage"]["slug"]), "name": names[i],
                       "connectedAt": iso(since[i]), "working": not c.get("disabled"),
                       "canTrade": c.get("type") == "trade",
                       "canTradeStocks": c.get("type") == "trade" and _may_trade(user_key, names[i]),
                       "accounts": [a | {"tradesStocks": a["id"] == at} for a in money.get(i, [])]}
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
                                 detail="Osprey can see its cash and holdings. It trades there only "
                                        "if you say so.")
        gone = rows.keys() - names.keys()
        for i in gone:
            session.delete(rows[i])
        session.commit()
        home = session.get(StockHome, user_key)
        lost = home is not None and home.link_id not in {i for i in names if not rows[i].removed}
        since = {i: rows[i].connected_at for i in names if not rows[i].removed}
    if gone:
        _crypto_off(session, user_key, set(gone), now)
    if lost:  # disconnected at the broker or at SnapTrade
        _leave(session, user_key, now, "Your broker account is no longer connected")
    return since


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
    home = session.get(StockHome, user_key)
    if home is not None and home.link_id == link_id:
        _leave(session, user_key, now, f"You disconnected your {row.broker} account")
    _crypto_off(session, user_key, {link_id}, now)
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


def history(session: Session, user_key: str, link_id: str, account_id: str) -> list[dict[str, Any]]:
    """Money in and out of one connected account and its trades, newest first."""
    snap, user, link = _require(user_key), _user(session, user_key), session.get(LinkedBroker, link_id)
    if user is None or link is None or link.user_key != user_key or link.removed:
        raise not_found()
    try:
        return stocks.history_json(snapbroker.history(snap, user, account_id))
    except BrokerError as e:
        raise (not_found() if e.status == 404 else _unreachable(e)) from None


def reach(session: Session, user_key: str) -> tuple[SnapTrade, SnapUser] | None:
    """SnapTrade and the person's user there, or None when they may not use it or never connected a broker."""
    user = _user(session, user_key) if allowed(user_key) else None
    return (_snap, user) if _snap is not None and user is not None else None


def links_at(session: Session, user_key: str, broker: str) -> set[str]:
    """The ids of the person's connections to one broker (by its name in NAMES), as last seen."""
    return set(session.scalars(select(LinkedBroker.id).where(
        LinkedBroker.user_key == user_key, LinkedBroker.broker == broker, LinkedBroker.removed.is_(False))))


def _crypto_off(session: Session, user_key: str, link_ids: set[str], now: datetime) -> None:
    """Crypto traded at these connections turns off: they are gone."""
    from .coinbase import gate  # (gate imports this module)

    gate.link_gone(session, user_key, link_ids, now)


# --- the account stock orders go to ---

def _may_trade(user_key: str, broker: str) -> bool:
    return realmoney.may_link(user_key) and (broker in TRIED or realmoney.is_owner(user_key))


def _trades(user_key: str, broker: str) -> list[str]:
    """What Osprey could trade for them there once connected. Nothing: they can only see what is in it."""
    from .coinbase import gate

    crypto = broker == gate.BROKER and gate.may_use(user_key.removeprefix("privy:"))
    return [*(["crypto"] if crypto else []), *(["stocks"] if _may_trade(user_key, broker) else [])]


def stock_home(session: Session, user_key: str) -> bool:
    """Whether they picked a connected broker for stocks. While they have, nothing falls back to Alpaca."""
    return session.get(StockHome, user_key) is not None


def stock_broker(session: Session, user_key: str) -> SnapBroker | None:
    """The account they picked, or None when it can't be used now. The same object while nothing changes
    (realmoney.check_send compares it)."""
    home = session.get(StockHome, user_key)
    link = session.get(LinkedBroker, home.link_id) if home else None
    if _snap is None or home is None or link is None or link.removed or not _may_trade(user_key, link.broker):
        return None
    user = _user(session, user_key)
    if user is None:
        return None
    key = (home.account_id, user.user_id, user.secret)
    kept = _homes.get(user_key)
    if kept is None or kept[0] != key:
        kept = _homes[user_key] = key, SnapBroker(_snap, user, home.account_id, link.broker)
    return kept[1]


def trade_stocks(session: Session, user_key: str, link_id: str, account_id: str, on: bool, now: datetime) -> None:
    """Their real-money stock orders go to this account from now on (`on`), or no longer do. Either way real money for
    stocks turns off first, so what runs at the old account stops there and nothing moves without REAL MONEY typed
    again. Nothing is sold."""
    snap, user, link = _require(user_key), _user(session, user_key), session.get(LinkedBroker, link_id)
    if user is None or link is None or link.user_key != user_key or link.removed:
        raise not_found()
    home = session.get(StockHome, user_key)
    here = home is not None and (home.link_id, home.account_id) == (link_id, account_id)
    if on == here:
        return
    if not on:
        if home is not None and home.link_id == link_id:
            _leave(session, user_key, now, f"You stopped trading stocks at {link.broker}")
        return
    if not _may_trade(user_key, link.broker):
        raise bad_request("broker_cant_trade", f"Osprey can't trade stocks at {link.broker} yet.")
    try:
        c = next((c for c in snap.connections(user) if str(c["id"]) == link_id), None)
        if c is None or c.get("disabled") or c.get("type") != "trade":
            raise bad_request("broker_cant_trade", f"Sign in to {link.broker} again first.")
        if account_id not in {a["id"] for a in snap.accounts(user, link_id) if a.get("status") not in
                              ("closed", "archived")}:
            raise not_found()
    except BrokerError as e:
        raise _unreachable(e) from None
    _move(session, user_key, now, f"You chose {link.broker} for stocks",
          StockHome(user_key=user_key, link_id=link_id, account_id=account_id, chosen_at=now))
    ledger.add_entry(session, user_key=user_key, kind="real_money", now=now, title=f"Chose {link.broker} for stocks",
                     detail="Your real-money stock orders go there once you turn on real money for stocks.")
    session.commit()


def _leave(session: Session, user_key: str, now: datetime, why: str) -> None:
    _move(session, user_key, now, why, None)
    session.commit()


def _move(session: Session, user_key: str, now: datetime, why: str, to: StockHome | None) -> None:
    key = stocks.cache_key(realmoney.OWNER, user_key)
    with accounts.account_lock(stocks.lock_key(key)):
        realmoney.turn_off(session, user_key, now, why)
        stocks.untrack_real(session, user_key, now)
        old = session.get(StockHome, user_key)
        if old is not None:
            session.delete(old)
            session.flush()
        if to is not None:
            session.add(to)
        session.commit()
    _homes.pop(user_key, None)
    stocks.get_stocks().forget_holdings(key)
