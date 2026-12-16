"""Real money for stocks, the owner only (owner, 2026-12-16; docs/stocks-plan.md decision 15, cleared by the lawyer).

The owner, and nobody else, may trade real money: stocks only, in the owner's own live Alpaca account, with hard caps.
Crypto stays testnet. It is off unless the server's git-ignored .env has the owner's live key (ALPACA_LIVE_KEY_ID,
ALPACA_LIVE_SECRET_KEY) and the owner's Privy DID (REAL_MONEY_PRIVY_DID). The keys are never logged or returned.

- Allowlist (`allowed`): exactly one user, the Privy user whose key is "privy:" + REAL_MONEY_PRIVY_DID. A device
  (Demo) user never is. Every real-money route and every real-money broker lookup checks it.
- The switch (RealMoneySwitch), kept on the server: while on, the owner's new stock orders, mixes, rules and recurring
  buys use the real-money account, owner "real" (stocks.broker_for). Runs keep the account they started on, and a
  recurring buy the one it was set up in (RealMoneyRecurring). Turning it off stops the runs and recurring buys on
  "real" (nothing is sold) and skips what waits for an OK. With the keys or the DID gone, the switch reads as off and
  "real" can't trade (503 real_money_off).
- Caps (REAL_MONEY_MAX_TRADE_USD, REAL_MONEY_MAX_TOTAL_USD; 100 and 500 by default), checked in stocks.send, which
  every order passes (hand orders, recurring buys, and the legs of stock mixes and rules): a buy over the cap a trade,
  or one that would take the live account's positions plus its open buys (also ones placed outside Osprey) past the
  total, is refused there and recorded as not traded. Sells are never capped. The app can't change the caps. Every
  other check (the kill switch, Pause everything, your limits, access tiers, approvals) still applies before it. A
  recurring buy over the cap a trade isn't saved, and a stock mix or rule doesn't start on real money when its money
  would take the account past the total or its biggest buy is over the cap a trade (check_start).
- At each start (main.create_app), a switch left on for someone who isn't allowed now is turned off for good, and its
  real-money runs and recurring buys stop (fail safe). That is whenever configured() fails: the live keys or the DID
  were taken away or the DID changed, but also a mistyped cap (not a plain number above 0) or a missing paper key
  (stocks off). After fixing .env, the owner turns it on again and types REAL MONEY.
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
from .models import RealMoneyRecurring, RealMoneySwitch, StockOrder, User
from .money import to_cents, usd

OWNER = "real"  # the stock account owner value (beside "osprey" and "own")
CONFIRM = "REAL MONEY"  # what the owner types to turn it on
DID_PREFIX = "did:privy:"
NOT_SET_UP = "Real money isn't set up on this server right now."
OFF = "Real money for stocks is off."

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


def configured() -> bool:
    """The keys, the DID and both caps are set, the live broker is made, and stocks are on (the price feed)."""
    from .stocks import get_stocks

    s = get_settings()
    return (_live is not None and bool(s.alpaca_live_key_id) and bool(s.alpaca_live_secret_key)
            and owner_did() is not None
            and s.real_money_max_trade_usd > 0 and s.real_money_max_total_usd > 0 and get_stocks().on)


def allowed(user_key: str) -> bool:
    """The one user who may use real money for stocks: the owner (is_owner), with stocks' real money set up."""
    return is_owner(user_key) and configured()


def _switch_on(session: Session, user_key: str) -> bool:
    row = session.get(RealMoneySwitch, user_key, populate_existing=True)
    return row is not None and row.is_on


def is_on(session: Session, user_key: str) -> bool:
    """Whether this user's new stock orders, mixes, rules and recurring buys use real money now."""
    return allowed(user_key) and _switch_on(session, user_key)


def broker(session: Session, user_key: str) -> Broker:
    """The real-money account's broker, for trading: only for the allowlisted owner with the switch on. Raises 503
    real_money_off (not set up, or off) or 403 real_money_not_allowed; never falls back to a paper account."""
    if not configured() or _live is None:
        raise ApiError(503, "real_money_off", NOT_SET_UP)
    if not allowed(user_key):
        raise ApiError(403, "real_money_not_allowed", "Real money isn't available for this account.")
    if not _switch_on(session, user_key):
        raise ApiError(503, "real_money_off", OFF)
    return _live


def follower(user_key: str) -> Broker | None:
    """The real-money account's broker for following orders already sent (stocks.sync_orders), whether the switch is
    on or not; None when it isn't set up or this isn't the owner."""
    return _live if allowed(user_key) else None


def check_choice(session: Session, user_key: str, owner: str, real_money: bool | None) -> None:
    """The app says whether its screen showed REAL MONEY for a new order, mix, rule or recurring buy (`realMoney`).
    If that isn't where it would go now, nothing is done (409), so a screen that is out of date never spends real
    money, or shows pretend money for a real order. None: not asked (a recurring buy's run). Anyone who isn't the
    owner (never allowed, and no switch of their own) has the flag ignored: nothing tells them real money exists."""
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

def caps_cents() -> tuple[int, int]:
    """(the most a buy, the most in stocks), in cents."""
    s = get_settings()
    return to_cents(s.real_money_max_trade_usd), to_cents(s.real_money_max_total_usd)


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


def check_trade_cap(cents: int) -> None:
    """A real-money recurring buy is saved only within the cap a trade (else every run would be refused)."""
    most = caps_cents()[0]
    if cents > most:
        raise bad_request("real_money_cap", f"Real money is capped at {_dollars(most)} a trade.")


def check_biggest_buy(cents: int, word: str) -> None:
    """A real-money stock mix or rule whose biggest buy (`cents`) is over the cap a trade doesn't start (or resume, for
    a rule): every such buy would be refused. `word`: "mix" or "rule"."""
    most = caps_cents()[0]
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

    check_biggest_buy(biggest_buy_cents, word)
    total = caps_cents()[1]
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
    not go to this broker: a paper account's order to the live broker, or a real-money order that isn't the owner's,
    with the switch on, to the live broker. Returns why a real-money buy is over a cap (send records it as refused),
    else None. Raises BrokerError when the account can't be read for the caps (nothing recorded: tried again)."""
    if owner != OWNER:
        if _live is not None and sent_to is _live:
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
    most, total = caps_cents()
    if usd_cents > most:
        return f"Real money is capped at {_dollars(most)} a trade."
    after = used_cents(session, user_key, live, now) + usd_cents
    if after > total:
        return f"Real money is capped at {_dollars(total)} in stocks: this buy would take it to {_dollars(after)}."
    return None


def _dollars(cents: int) -> str:
    """$100, $612.50."""
    return f"${cents // 100:,}" if cents % 100 == 0 else f"${cents / 100:,.2f}"


# --- the routes ---

def status_json(session: Session, user: User, now: datetime) -> dict[str, Any]:
    """GET /stocks/real-money. Anyone but the owner (or with it not set up): {available: false}, nothing more."""
    if not allowed(user.key):
        return {"available": False}
    on = _switch_on(session, user.key)
    most, total = caps_cents()
    used = None
    if on and _live is not None:
        try:
            used = used_cents(session, user.key, _live, now)
        except BrokerError:
            used = None
    return {"available": True, "on": on, "maxTradeUsd": usd(most), "maxTotalUsd": usd(total), "usedUsd": usd(used)}


def switch(session: Session, user: User, on: bool, confirm: str | None, now: datetime) -> None:
    """POST /stocks/real-money: the owner turns it on (`confirm` must be exactly REAL MONEY, and the live key must
    read its account) or off (the runs and recurring buys on "real" stop, nothing is sold). Anyone else: 404, as for
    a path that doesn't exist. Commits."""
    from . import stocks

    if not allowed(user.key) or _live is None:
        raise not_found()
    with accounts.account_lock(stocks.lock_key(stocks.cache_key(OWNER, user.key))):
        row = session.get(RealMoneySwitch, user.key, populate_existing=True)
        if on:
            if confirm != CONFIRM:
                raise bad_request("real_money_confirm", f"Type {CONFIRM} to turn on real money.")
            if row is not None and row.is_on:
                return
            try:
                _live.account()  # a key that can't read its account doesn't turn it on
            except BrokerError as e:
                raise ApiError(503, "broker_unavailable", e.message) from None
            if row is None:
                row = RealMoneySwitch(user_key=user.key, is_on=False, changed_at=now)
                session.add(row)
            row.is_on, row.changed_at = True, now
            most, total = caps_cents()
            ledger.add_entry(session, user_key=user.key, kind="real_money", now=now,
                             title="Turned on real money for stocks",
                             detail=f"New stock orders, mixes, rules and recurring buys use your real-money account at "
                                    f"Alpaca, capped at {_dollars(most)} a trade and {_dollars(total)} in stocks.")
        else:
            if row is None or not row.is_on:
                return
            row.is_on, row.changed_at = False, now
            _stop(session, user.key, now, by_you=True)
        session.commit()


def _stop(session: Session, user_key: str, now: datetime, by_you: bool) -> None:
    """The switch went off: the runs and recurring buys on "real" stop, what waits for an OK is skipped, nothing is
    sold. Does not commit; hold the account's lock."""
    from . import stockmix, stockrecurring

    stockmix.stop_real(session, user_key, now, by_you=by_you)
    stockrecurring.stop_real(session, user_key, now, by_you=by_you)
    why = "" if by_you else "Real money isn't set up on the server any more, so it was turned off. "
    ledger.add_entry(session, user_key=user_key, kind="real_money", now=now, title="Turned off real money for stocks",
                     detail=f"{why}Your real-money stock mixes, rules and recurring buys stopped, and what waited for "
                            "your OK was skipped. Nothing was sold; orders already sent to Alpaca still go through. "
                            "New stock orders use your paper account again.")


def turn_off_where_not_allowed(session: Session, now: datetime) -> None:
    """At each start (main.create_app): a switch left on for someone who isn't allowed now (the keys or the DID were
    taken away, or the DID changed) is turned off, and its runs and recurring buys stop. When the config comes back,
    turning it on needs REAL MONEY again. Commits."""
    from . import stocks

    for row in session.scalars(select(RealMoneySwitch).where(RealMoneySwitch.is_on.is_(True))).all():
        if allowed(row.user_key):
            continue
        with accounts.account_lock(stocks.lock_key(stocks.cache_key(OWNER, row.user_key))):
            row.is_on, row.changed_at = False, now
            _stop(session, row.user_key, now, by_you=False)
            session.commit()


def recurring_is_real(session: Session, recurring_id: str) -> bool:
    return session.get(RealMoneyRecurring, recurring_id) is not None
