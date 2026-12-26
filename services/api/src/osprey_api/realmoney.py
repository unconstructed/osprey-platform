"""Real money for stocks: the owner (owner, 2026-12-16) and invited customers (owner, 2026-12-20: "I can change my own
rule. Customers will need to trade real money soon anyway."). docs/stocks-plan.md decisions 15 (cleared by the lawyer),
24 and 25; CLAUDE.md, rule 3.

Each trades real money only in their own account, live at Alpaca or at a broker they connected through SnapTrade and
picked for stocks (brokerlinks.py; owner, 2026-12-26), stocks only, with hard caps. Everything else stays test
money. Nobody has it unless the server's git-ignored .env says so; keys and tokens are never logged or returned.

- Who (`allowed`): the owner, the Privy user "privy:" + REAL_MONEY_PRIVY_DID, in the account of the owner's live key
  (ALPACA_LIVE_KEY_ID, ALPACA_LIVE_SECRET_KEY: `configured`); and each invited customer, a Privy user whose DID is in
  REAL_MONEY_INVITED_DIDS, or every Privy user when it says `all` (owner, 2026-12-20: "I have to add every individual
  customer?!"), in their own live account connected with Alpaca's sign-in (connections.py; no key of theirs
  on the server: `customers_configured`). The owner is never on the invite path. A device (Demo) user never is
  either. Every real-money route and every real-money broker lookup checks it, and each user's orders only ever go to
  their own live account (check_send).
- The switch (RealMoneySwitch), kept on the server, one per user: while on, their new stock orders, mixes, rules and
  recurring buys use their real-money account, owner "real" (stocks.broker_for). Runs keep the account they started
  on, and a recurring buy the one it was set up in (RealMoneyRecurring). Turning it off stops the runs and recurring
  buys on "real" (nothing is sold) and skips what waits for an OK. A customer turns it on only with a live account
  connected; connecting another one or disconnecting turns it off. With the config gone, the switch reads as off and
  "real" can't trade (503 real_money_off).
- Caps (REAL_MONEY_MAX_TRADE_USD, REAL_MONEY_MAX_TOTAL_USD; 100 and 500 by default, for each user), checked in
  stocks.send, which every order passes (hand orders, recurring buys, and the legs of stock mixes and rules): a buy
  over the cap a trade, or one that would take the live account's positions plus its open buys (also ones placed
  outside Osprey) past the total, is refused there and recorded as not traded. Sells are never capped. In the app each
  user can set their own caps lower (RealMoneyCaps), never above the server's. Every other check (the kill switch,
  Pause everything, your limits, access tiers, approvals) still applies before it. A recurring buy over the cap a
  trade isn't saved, and a stock mix or rule doesn't start on real money when its money would take the account past
  the total or its biggest buy is over the cap a trade (check_start).
- At each start (main.create_app), a switch left on for someone who can't use it now is turned off for good, and its
  real-money runs and recurring buys stop (fail safe): the live keys or the DID taken away or changed, a DID taken off
  the invite list, a live connection gone, but also a mistyped cap (not a plain number above 0) or a missing paper key
  (stocks off). After fixing .env, the user turns it on again and types REAL MONEY.
"""

from datetime import datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from . import accounts, ledger
from .broker import Broker, BrokerError, Order
from .config import get_settings
from .errors import ApiError, bad_request, not_found
from .models import RealMoneyCaps, RealMoneyRecurring, RealMoneySwitch, StockOrder, User
from .money import to_cents, usd

OWNER = "real"  # the stock account owner value (beside "osprey" and "own")
CONFIRM = "REAL MONEY"  # what the user types to turn it on
DID_PREFIX = "did:privy:"
NOT_SET_UP = "Real money isn't set up on this server right now."
OFF = "Real money for stocks is off."
NO_ACCOUNT = "Connect your real-money stock account in Account first."

_live: Broker | None = None


class Refused(BrokerError):
    """A real-money order Osprey itself refused (a cap, or real money isn't on for it). `code` is the API's."""

    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(status, message)
        self.code = code


def set_live(broker: Broker | None) -> None:
    """The owner's live broker (alpaca.AlpacaLiveBroker; a fake in tests), set by main.create_app."""
    global _live
    _live = broker


def owner_did() -> str | None:
    """REAL_MONEY_PRIVY_DID when it is set to a Privy DID ("did:privy:..."), else None."""
    did = get_settings().real_money_privy_did
    return did if did.startswith(DID_PREFIX) and len(did) > len(DID_PREFIX) else None


def is_owner(user_key: str) -> bool:
    """The owner's own Privy user, "privy:" + REAL_MONEY_PRIVY_DID (never a device user). Stocks and crypto
    (realcrypto/gate.py) both start from this; each then needs its own config."""
    did = owner_did()
    return did is not None and user_key == "privy:" + did


def _caps_and_stocks() -> bool:
    from .stocks import get_stocks

    s = get_settings()
    return s.real_money_max_trade_usd > 0 and s.real_money_max_total_usd > 0 and get_stocks().on


def configured() -> bool:
    """The owner's: the keys, the DID and both caps are set, the live broker is made, and stocks are on (the price
    feed)."""
    s = get_settings()
    return (_live is not None and bool(s.alpaca_live_key_id) and bool(s.alpaca_live_secret_key)
            and owner_did() is not None and _caps_and_stocks())


def _invite_words() -> list[str]:
    return get_settings().real_money_invited_dids.replace(",", " ").split()


def invited_dids() -> frozenset[str]:
    """REAL_MONEY_INVITED_DIDS: the Privy DIDs in it ("did:privy:..."), split at commas or spaces; anything else is
    left out."""
    return frozenset(w for w in _invite_words() if w.startswith(DID_PREFIX) and len(w) > len(DID_PREFIX))


def everyone_invited() -> bool:
    """REAL_MONEY_INVITED_DIDS says `all` (any case): every Privy user is invited, without a list."""
    return any(w.lower() == "all" for w in _invite_words())


def invited(user_key: str) -> bool:
    """An invited customer: a Privy user whose DID is on the invite list, or any Privy user when the list says `all`.
    Never the owner (the owner's own key), a device (Demo) user or the real crypto book."""
    did = user_key.removeprefix("privy:")
    if is_owner(user_key) or not user_key.startswith("privy:") or not (did.startswith(DID_PREFIX)
                                                                         and len(did) > len(DID_PREFIX)):
        return False
    return everyone_invited() or did in invited_dids()


def customers_configured() -> bool:
    """Invited customers': Alpaca's sign-in and the token key (connections.available), both caps, and stocks on."""
    from .connections import available

    return available() and _caps_and_stocks()


def allowed_by_connection(user_key: str) -> bool:
    """An invited customer, with real money set up for customers: may connect a live account."""
    return invited(user_key) and customers_configured()


def allowed(user_key: str) -> bool:
    """Who may use real money for stocks: the owner with the owner's set up, or an invited customer with customers'
    set up. A customer still needs a live account connected to turn it on or trade (_account)."""
    return (is_owner(user_key) and configured()) or allowed_by_connection(user_key) or may_link(user_key)


def may_link(user_key: str) -> bool:
    """Who may use real money for stocks at a broker they connect through SnapTrade: with its keys and both caps set."""
    from .brokerlinks import allowed as may_connect

    return may_connect(user_key) and _caps_and_stocks()


def _account(session: Session, user_key: str) -> Broker | None:
    """The user's real-money account: the owner's live key, or an invited customer's own live connection; None when
    not allowed or not connected."""
    from .brokerlinks import stock_broker, stock_home
    from .connections import live_broker

    if stock_home(session, user_key):  # they picked a connected broker: never another account in its place
        return stock_broker(session, user_key)
    if is_owner(user_key):
        return _live if configured() else None
    return live_broker(session, user_key) if allowed_by_connection(user_key) else None


def usable(session: Session, user_key: str) -> bool:
    """Allowed, with a real-money account to trade in."""
    return allowed(user_key) and _account(session, user_key) is not None


def is_live(b: Broker | None) -> bool:
    """Whether `b` is a real-money account: the owner's, or any customer's live connection."""
    from .connections import is_live_broker

    return b is not None and (b is _live or getattr(b, "real_money", False) is True or is_live_broker(b))


def _switch_on(session: Session, user_key: str) -> bool:
    row = session.get(RealMoneySwitch, user_key, populate_existing=True)
    return row is not None and row.is_on


def is_on(session: Session, user_key: str) -> bool:
    """Whether this user's new stock orders, mixes, rules and recurring buys use real money now."""
    return allowed(user_key) and _switch_on(session, user_key)


def broker(session: Session, user_key: str) -> Broker:
    """The user's own real-money account's broker, for trading: only for an allowed user with the switch on. Raises
    503 real_money_off (not set up, or off), 403 real_money_not_allowed, or 503 real_money_signin (a customer's live
    connection is gone or can't be read); never falls back to a paper account or another user's account."""
    if not allowed(user_key):
        if not configured() or is_owner(user_key) or invited(user_key):
            raise ApiError(503, "real_money_off", NOT_SET_UP)
        raise ApiError(403, "real_money_not_allowed", "Real money isn't available for this account.")
    if not _switch_on(session, user_key):
        raise ApiError(503, "real_money_off", OFF)
    live = _account(session, user_key)
    if live is None:
        raise ApiError(503, "real_money_signin", NO_ACCOUNT)
    return live


def follower(session: Session, user_key: str) -> Broker | None:
    """The user's real-money account's broker for following orders already sent (stocks.sync_orders), whether the
    switch is on or not; None when it isn't set up, not connected, or this user can't use real money."""
    return _account(session, user_key) if allowed(user_key) else None


def check_choice(session: Session, user_key: str, owner: str, real_money: bool | None) -> None:
    """The app says whether its screen showed REAL MONEY for a new order, mix, rule or recurring buy (`realMoney`).
    If that isn't where it would go now, nothing is done (409), so a screen that is out of date never spends real
    money, or shows pretend money for a real order. None: not asked (a recurring buy's run). Anyone who can't use real
    money (never allowed, and no switch of their own) has the flag ignored: nothing tells them real money exists."""
    if real_money is None:
        return
    if not allowed(user_key) and session.get(RealMoneySwitch, user_key) is None:
        return
    if owner == OWNER and not real_money:
        raise ApiError(409, "real_money_changed", "Real money for stocks is on now, so nothing was done. Check and "
                                                  "try again.")
    if owner != OWNER and real_money:
        raise ApiError(409, "real_money_changed", "Real money for stocks is off now, so nothing was done. Check and "
                                                  "try again.")


# --- the caps ---

def server_caps_cents() -> tuple[int, int]:
    """The server's (the most a buy, the most in stocks), in cents: the most anyone may set."""
    s = get_settings()
    return to_cents(s.real_money_max_trade_usd), to_cents(s.real_money_max_total_usd)


def caps_cents(session: Session, user_key: str) -> tuple[int, int]:
    """This user's (the most a buy, the most in stocks), in cents: the server's, or their own when lower."""
    most, total = server_caps_cents()
    own = session.get(RealMoneyCaps, user_key)
    if own is not None:
        most = min(most, own.max_trade_cents) if own.max_trade_cents is not None else most
        total = min(total, own.max_total_cents) if own.max_total_cents is not None else total
    return most, total


def used_cents(session: Session, user_key: str, live: Broker, now: datetime) -> int:
    """What the real-money account has in stocks, as Alpaca has it: its positions' market value plus what isn't
    filled yet of its open buys (also ones placed outside Osprey), plus Osprey's buys whose answer was lost and that
    Alpaca doesn't list (they may have been placed). Read in that order (Osprey's, the open buys, the positions), so a
    buy that fills between two reads counts twice, never zero times. Raises BrokerError when the account can't be
    read."""
    from .stocklevels import UNSURE as NOT_SURE
    from .stocks import get_stocks

    mine = {o.id: o.usd_cents for o in session.scalars(select(StockOrder).where(
        StockOrder.owner == OWNER, StockOrder.user_key == user_key, StockOrder.side == "buy",
        StockOrder.status.in_(NOT_SURE))).all()}
    buys = live.open_buys()
    held = sum((abs(p.market_value) for p in live.positions()), Decimal(0))
    by_qty = [o.symbol for o in buys if o.notional is None and o.limit_price is None]
    prices = {s: q.price for s, q in get_stocks().quotes(by_qty, now).items()} if by_qty else {}
    listed = {o.order_id for o in buys}
    return (to_cents(held) + sum(to_cents(_left(o, prices.get(o.symbol))) for o in buys)
            + sum(cents for oid, cents in mine.items() if oid not in listed))


def _left(o: Order, price: Decimal | None) -> Decimal:
    """What isn't filled yet of an open buy, in dollars: by dollars (notional), or by shares at its limit or the price
    now."""
    if o.notional is not None:
        return max(o.notional - o.filled_qty * (o.filled_avg_price or 0), Decimal(0))
    at = o.limit_price or price
    if at is None:
        raise BrokerError(0, "Your real-money account's open orders can't be checked right now. Try again in a minute.")
    return max((o.qty or Decimal(0)) - o.filled_qty, Decimal(0)) * at


def check_trade_cap(session: Session, user_key: str, cents: int) -> None:
    """A real-money recurring buy is saved only within the cap a trade (else every run would be refused)."""
    most = caps_cents(session, user_key)[0]
    if cents > most:
        raise bad_request("real_money_cap", f"Real money is capped at {_dollars(most)} a trade.")


def check_biggest_buy(session: Session, user_key: str, cents: int, word: str) -> None:
    """A real-money stock mix or rule whose biggest buy (`cents`) is over the cap a trade doesn't start (or resume, for
    a rule): every such buy would be refused. `word`: "mix" or "rule"."""
    most = caps_cents(session, user_key)[0]
    if cents > most:
        raise bad_request("real_money_cap", f"Real money is capped at {_dollars(most)} a trade: this {word}'s biggest "
                                            f"buy would be {_dollars(cents)}.")


def check_start(session: Session, user_key: str, live: Broker, cents: int, biggest_buy_cents: int, word: str,
                now: datetime) -> None:
    """A stock mix or a rule that buys starts on real money only within the caps, else every buy it makes would be
    refused at send and its cash stay kept: its biggest buy (`biggest_buy_cents`: a mix's first buy of its largest
    holding, a rule's amount a buy) within the cap a trade, and its money (`cents`) within the total, less what the
    account has in stocks now (used_cents) and what the other real-money runs keep. Raises 400 real_money_cap, or 503
    broker_unavailable when the account can't be read (it doesn't start). `word`: "mix" or "rule". Hold the account's
    lock."""
    from .stockmix import book, runs_on
    from .stocks import cache_key

    check_biggest_buy(session, user_key, biggest_buy_cents, word)
    total = caps_cents(session, user_key)[1]
    try:
        used = used_cents(session, user_key, live, now)
    except BrokerError as e:
        raise ApiError(503, "broker_unavailable", e.message) from None
    kept = sum((max(book(session, r).cash, Decimal(0)) for r in runs_on(session, cache_key(OWNER, user_key))),
               Decimal(0))  # the other runs' cash not spent yet (what they spent is in used)
    after = used + to_cents(kept) + cents
    if after > total:
        raise bad_request("real_money_cap", f"Real money is capped at {_dollars(total)} in stocks: this {word} would "
                                            f"take it to {_dollars(after)}.")


def check_send(session: Session, user_key: str, owner: str, sent_to: Broker, side: str, usd_cents: int,
               now: datetime) -> str | None:
    """stocks.send's check on every order, before it is recorded. Raises Refused (nothing recorded) when the order may
    not go to this broker: a paper account's order to any real-money account, or a real-money order that isn't an
    allowed user's, with the switch on, to that user's own real-money account. Returns why a real-money buy is over a
    cap (send records it as refused), else None. Raises BrokerError when the account can't be read for the caps
    (nothing recorded: tried again)."""
    if owner != OWNER:
        if is_live(sent_to):
            raise Refused(403, "real_money_not_allowed", "This order can't go to the real-money account.")
        return None
    try:
        live = broker(session, user_key)
    except ApiError as e:
        raise Refused(e.status, e.code, e.message) from None
    if sent_to is not live:
        raise Refused(403, "real_money_not_allowed", "This order can't go to the real-money account.")
    if side != "buy":
        return None  # sells are never capped
    most, total = caps_cents(session, user_key)
    if usd_cents > most:
        return f"Real money is capped at {_dollars(most)} a trade."
    after = used_cents(session, user_key, live, now) + usd_cents
    if after > total:
        return f"Real money is capped at {_dollars(total)} in stocks: this buy would take it to {_dollars(after)}."
    return None


def dollars(cents: int) -> str:
    """$100, $612.50."""
    return f"${cents // 100:,}" if cents % 100 == 0 else f"${cents / 100:,.2f}"


_dollars = dollars


# --- the routes ---

def status_json(session: Session, user: User, now: datetime) -> dict[str, Any]:
    """GET /stocks/real-money. Anyone who can't use it (or with it not set up): {available: false}, nothing more.
    `account`: whether a real-money account is there to trade in (a customer connects one first). `maxTradeUsd` and
    `maxTotalUsd` are this user's caps; `limitTradeUsd` and `limitTotalUsd` the server's, the most they may set."""
    if not allowed(user.key):
        return {"available": False}
    on = _switch_on(session, user.key)
    live = _account(session, user.key)
    most, total = caps_cents(session, user.key)
    limit_trade, limit_total = server_caps_cents()
    used = None
    if on and live is not None:
        try:
            used = used_cents(session, user.key, live, now)
        except BrokerError:
            used = None
    return {"available": True, "on": on, "account": live is not None, "maxTradeUsd": usd(most),
            "maxTotalUsd": usd(total), "limitTradeUsd": usd(limit_trade), "limitTotalUsd": usd(limit_total),
            "usedUsd": usd(used)}


def switch(session: Session, user: User, on: bool, confirm: str | None, now: datetime) -> None:
    """POST /stocks/real-money: an allowed user turns it on (`confirm` must be exactly REAL MONEY, and their
    real-money account must be there and read) or off (the runs and recurring buys on "real" stop, nothing is sold).
    Anyone else: 404, as for a path that doesn't exist. Commits."""
    from . import stocks

    if not allowed(user.key):
        raise not_found()
    with accounts.account_lock(stocks.lock_key(stocks.cache_key(OWNER, user.key))):
        row = session.get(RealMoneySwitch, user.key, populate_existing=True)
        if on:
            if confirm != CONFIRM:
                raise bad_request("real_money_confirm", f"Type {CONFIRM} to turn on real money.")
            if row is not None and row.is_on:
                return
            live = _account(session, user.key)
            if live is None:
                raise ApiError(409, "real_money_no_account", NO_ACCOUNT)
            try:
                live.account()  # a key or token that can't read its account doesn't turn it on
            except BrokerError as e:
                raise ApiError(503, "broker_unavailable", e.message) from None
            if row is None:
                row = RealMoneySwitch(user_key=user.key, is_on=False, changed_at=now)
                session.add(row)
            row.is_on, row.changed_at = True, now
            most, total = caps_cents(session, user.key)
            ledger.add_entry(session, user_key=user.key, kind="real_money", now=now,
                             title="Turned on real money for stocks",
                             detail=f"New stock orders, mixes, rules and recurring buys use your real-money account at "
                                    f"{live.name}, capped at {_dollars(most)} a trade and {_dollars(total)} in stocks.")
        else:
            if row is None or not row.is_on:
                return
            row.is_on, row.changed_at = False, now
            _stop(session, user.key, now, by_you=True)
        session.commit()


def set_caps(session: Session, user: User, trade_cents: int | None, total_cents: int | None, now: datetime) -> None:
    """POST /stocks/real-money/caps: an allowed user sets their own caps (None: the server's). Never above the
    server's (400 real_money_cap_limit); lower takes effect on the next buy (nothing is sold). Anyone else: 404.
    Commits."""
    from . import stocks

    if not allowed(user.key):
        raise not_found()
    limit_trade, limit_total = server_caps_cents()
    for cents, limit, what in ((trade_cents, limit_trade, "a trade"), (total_cents, limit_total, "in stocks")):
        if cents is not None and cents <= 0:
            raise bad_request("real_money_cap_limit", "A cap must be above $0.")
        if cents is not None and cents > limit:
            raise bad_request("real_money_cap_limit", f"The most you can set is {_dollars(limit)} {what}.")
    with accounts.account_lock(stocks.lock_key(stocks.cache_key(OWNER, user.key))):
        row = session.get(RealMoneyCaps, user.key, populate_existing=True)
        if row is None:
            row = RealMoneyCaps(user_key=user.key, changed_at=now)
            session.add(row)
        before = caps_cents(session, user.key)
        row.max_trade_cents, row.max_total_cents, row.changed_at = trade_cents, total_cents, now
        session.flush()
        most, total = caps_cents(session, user.key)
        if (most, total) != before:
            ledger.add_entry(session, user_key=user.key, kind="real_money", now=now,
                             title="Changed your real-money caps",
                             detail=f"Real money is now capped at {_dollars(most)} a trade and {_dollars(total)} in "
                                    "stocks. Nothing was sold: a lower cap only stops new buys.")
        session.commit()


def turn_off(session: Session, user_key: str, now: datetime, why: str) -> None:
    """Turns a user's switch off, if on, because their real-money account changed (connections.py; `why`: "You
    disconnected your real-money account"): the runs and recurring buys on "real" stop, nothing is sold. Does not
    commit; hold the account's lock."""
    row = session.get(RealMoneySwitch, user_key, populate_existing=True)
    if row is None or not row.is_on:
        return
    row.is_on, row.changed_at = False, now
    _stop(session, user_key, now, by_you=True, why=why)


def _stop(session: Session, user_key: str, now: datetime, by_you: bool, why: str | None = None) -> None:
    """The switch went off: the runs and recurring buys on "real" stop, what waits for an OK is skipped, nothing is
    sold. Does not commit; hold the account's lock."""
    from . import stockmix, stockrecurring

    stockmix.stop_real(session, user_key, now, by_you=by_you)
    stockrecurring.stop_real(session, user_key, now, by_you=by_you)
    first = (f"{why}, so real money was turned off. " if why else "" if by_you
             else "Real money isn't set up on the server any more, so it was turned off. ")
    ledger.add_entry(session, user_key=user_key, kind="real_money", now=now, title="Turned off real money for stocks",
                     detail=f"{first}Your real-money stock mixes, rules and recurring buys stopped, and what waited "
                            "for your OK was skipped. Nothing was sold; orders already sent to your broker still go "
                            "through.")


def turn_off_where_not_allowed(session: Session, now: datetime) -> None:
    """At each start (main.create_app): a switch left on for someone who can't use it now (the keys or the DID were
    taken away, the DID changed, the DID was taken off the invite list, or the live connection is gone) is turned off,
    and its runs and recurring buys stop. When the config comes back, turning it on needs REAL MONEY again. Commits."""
    from . import stocks

    for row in session.scalars(select(RealMoneySwitch).where(RealMoneySwitch.is_on.is_(True))).all():
        if usable(session, row.user_key):
            continue
        with accounts.account_lock(stocks.lock_key(stocks.cache_key(OWNER, row.user_key))):
            row.is_on, row.changed_at = False, now
            _stop(session, row.user_key, now, by_you=False)
            session.commit()


def recurring_is_real(session: Session, recurring_id: str) -> bool:
    return session.get(RealMoneyRecurring, recurring_id) is not None
