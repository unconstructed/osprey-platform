"""Stocks in Demo (docs/stocks-plan.md): prices, search and market hours from Osprey's one price feed, and orders to a
broker through the plug (broker.py). Demo stocks run on an Alpaca paper account, which is the record: cash, holdings
and fills come back from it; Osprey keeps only each order it sent (StockOrder) and its Activity.

Stock cash is the paper account's own, separate from crypto Demo cash (owner, 2026-12-14): nothing moves between them.
The one exception to paper is a user's own real-money account (owner "real", realmoney.py): the owner's (owner,
2026-12-16) or an invited customer's own live account (owner, 2026-12-20), only with real money switched on, capped in
send(), and never a fallback either way.
Every order passes the same platform and customer checks as a crypto hand trade (kill switch, your limits) first,
and your stock access: the quiz's level or God mode (stocklevels.py; Training wheels until the quiz is taken).
Answers from Alpaca are kept a few seconds, to stay well inside its rate limit (200 requests a minute).
"""

import logging
import threading
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from decimal import ROUND_DOWN, Decimal
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from . import accounts, ledger, realmoney, scheduler, stocklevels
from .broker import (
    FINAL,
    Asset,
    Broker,
    BrokerAccount,
    BrokerError,
    DailyBar,
    Market,
    MarketClock,
    Move,
    Order,
    Position,
    StockQuote,
)
from .config import get_settings
from .db import new_id
from .errors import ApiError, bad_request
from .models import StockMixOrder, StockOrder, User, iso, kill_switch_on
from .money import MIN_ORDER_CENTS, to_cents

log = logging.getLogger(__name__)

OFF = "Stocks aren't switched on for this server yet."
REAL_MONEY_NEEDED = "Connect your own stock account and turn on real money for stocks in Account first."
PAPER_NEEDED = "Connect your own Alpaca paper account first. It's free."
# An order whose answer was lost or was a server error (MaybeSent): it may be at Alpaca, so trying again could buy
# twice. The same words for paper and real money (code broker_unsure or real_money_unsure).
MAYBE_SENT = "We couldn't tell if your broker got this order. Check your orders before trying again."
MAYBE_SENT_CODES = ("broker_unsure", "real_money_unsure")
NEW_YORK = ZoneInfo("America/New_York")
# Shown before anything is searched: funds first, then a few of the biggest companies.
POPULAR = ("SPY", "VOO", "VTI", "QQQ", "SCHD", "AAPL", "MSFT", "NVDA", "AMZN", "GOOGL")
SEARCH_LIMIT = 20
QUOTE_SECONDS, CLOCK_SECONDS, ACCOUNT_SECONDS, ASSETS_SECONDS = 15, 60, 10, 12 * 3600
# A chart's range: the bar size, how far back to ask, and how long a fetched line is kept.
HISTORY_RANGES: dict[str, tuple[str, timedelta, int]] = {
    "1d": ("5Min", timedelta(days=5), 60),  # the latest trading day's bars only (see history)
    "1w": ("1Hour", timedelta(days=7), 600),
    "1m": ("1Day", timedelta(days=31), 1800),
    "1y": ("1Day", timedelta(days=366), 21_600),
}
OWNER_NAME = {"osprey": "Osprey's Demo account", "own": "Your own paper account", "real": "Your real-money account"}
BILLIONTH = Decimal("0.000000001")  # Alpaca's smallest fraction of a share
# Daily bars (Test it first and the stock mixes' trend): the most sessions one ask can have (10 years and a
# 300-session warm-up, with room; placeholder), and how many calendar days a session spans, weekends and holidays in.
DAILY_MAX_SESSIONS = 2900
DAYS_PER_SESSION = 1.45


@dataclass(frozen=True)
class Holdings:
    account: BrokerAccount
    positions: list[Position]


class StockService:
    """The feed, Osprey's own paper account, and short-lived copies of their answers. `market` and `osprey` are None
    when the server has no Alpaca key: stocks are then off and say so."""

    def __init__(self, market: Market | None, osprey: Broker | None) -> None:
        self.market, self.osprey = market, osprey
        self._lock = threading.Lock()
        self._assets: tuple[datetime, dict[str, Asset]] | None = None
        self._clock: tuple[datetime, MarketClock] | None = None
        self._quotes: dict[str, tuple[datetime, StockQuote]] = {}
        self._history: dict[tuple[str, str], tuple[datetime, list[tuple[int, float]]]] = {}
        self._holdings: dict[str, tuple[datetime, Holdings]] = {}
        self._daily: tuple[date, dict[str, list[DailyBar]]] | None = None  # (New York date, bars by symbol)

    @property
    def on(self) -> bool:
        return self.market is not None and self.osprey is not None

    def _feed(self) -> Market:
        if self.market is None:
            raise ApiError(503, "stocks_off", OFF)
        return self.market

    # --- the feed ---

    def assets(self, now: datetime) -> dict[str, Asset]:
        kept = self._assets
        if kept is None or (now - kept[0]).total_seconds() >= ASSETS_SECONDS:
            try:
                kept = (now, {a.symbol: a for a in self._feed().assets()})
            except BrokerError:
                if kept is None:
                    raise
            else:
                self._assets = kept
        return kept[1]

    def asset(self, symbol: str, now: datetime) -> Asset | None:
        return self.assets(now).get(symbol.upper())

    def clock(self, now: datetime) -> MarketClock:
        kept = self._clock
        if kept is None or (now - kept[0]).total_seconds() >= CLOCK_SECONDS:
            kept = (now, self._feed().clock())
            self._clock = kept
        return kept[1]

    def quotes(self, symbols: list[str], now: datetime) -> dict[str, StockQuote]:
        want = sorted({s.upper() for s in symbols})
        old = [s for s in want if s not in self._quotes or (now - self._quotes[s][0]).total_seconds() >= QUOTE_SECONDS]
        if old:
            try:
                got = self._feed().quotes(old)
            except BrokerError as e:
                log.warning("stock quotes failed: %s", e.message)
                got = {}
            with self._lock:
                for s, q in got.items():
                    self._quotes[s] = (now, q)
        return {s: self._quotes[s][1] for s in want if s in self._quotes}

    def search(self, query: str, now: datetime) -> list[Asset]:
        assets = self.assets(now)
        q = query.strip().upper()
        if not q:
            return [assets[s] for s in POPULAR if s in assets]
        exact = [assets[q]] if q in assets else []
        starts = sorted((a for a in assets.values() if a.symbol.startswith(q) and a.symbol != q),
                        key=lambda a: (len(a.symbol), a.symbol))
        named = [a for a in assets.values() if q in a.name.upper() and not a.symbol.startswith(q)]
        return (exact + starts + sorted(named, key=lambda a: a.symbol))[:SEARCH_LIMIT]

    def history(self, symbol: str, span: str, now: datetime) -> list[tuple[int, float]]:
        timeframe, back, keep = HISTORY_RANGES[span]
        kept = self._history.get((symbol, span))
        if kept is None or (now - kept[0]).total_seconds() >= keep:
            points = self._feed().bars(symbol, timeframe, now - back, now)
            if span == "1d" and points:  # the latest trading day: weekends and nights have no bars
                day = datetime.fromtimestamp(points[-1][0], NEW_YORK).date()
                points = [p for p in points if datetime.fromtimestamp(p[0], NEW_YORK).date() == day]
            kept = (now, points)
            self._history[(symbol, span)] = kept
        return list(kept[1])

    def daily(self, symbols: list[str], end: date, sessions: int, now: datetime) -> dict[str, list[DailyBar]]:
        """The last `sessions` closed sessions of each symbol up to `end` (a New York date), oldest first; symbols
        with no bars are left out. Each symbol is fetched once a New York day, as far back as the longest ask can
        go, and kept until the next day, so SPY's trend for every run and a test's holdings share one fetch."""
        today = now.astimezone(NEW_YORK).date()
        want = sorted({s.upper() for s in symbols})
        with self._lock:
            if self._daily is None or self._daily[0] != today:
                self._daily = (today, {})
            kept = self._daily[1]
            new = [s for s in want if s not in kept]
        if new:
            last = today - timedelta(days=1)
            got = self._feed().daily(new, last - timedelta(days=int(DAILY_MAX_SESSIONS * DAYS_PER_SESSION) + 10), last)
            with self._lock:
                for s in new:
                    kept[s] = [b for b in got.get(s, []) if b.day < today]  # a session still trading isn't closed
        out: dict[str, list[DailyBar]] = {}
        for s in want:
            bars = [b for b in kept.get(s, []) if b.day <= end]
            if bars:
                out[s] = bars[-sessions:]
        return out

    # --- a broker account ---

    def holdings(self, owner: str, broker: Broker, now: datetime, fresh: bool = False) -> Holdings:
        kept = self._holdings.get(owner)
        if fresh or kept is None or (now - kept[0]).total_seconds() >= ACCOUNT_SECONDS:
            kept = (now, Holdings(broker.account(), broker.positions()))
            self._holdings[owner] = kept
        return kept[1]

    def forget_holdings(self, owner: str) -> None:
        self._holdings.pop(owner, None)


_service = StockService(None, None)


def get_stocks() -> StockService:
    return _service


def set_stocks(s: StockService) -> None:
    global _service
    _service = s


def cache_key(owner: str, user_key: str) -> str:
    """Whose holdings a kept copy is: Osprey's shared account ("osprey"), one customer's own paper account
    ("own:<user key>"), or the owner's real-money account ("real:<user key>")."""
    if owner not in OWNER_NAME:
        raise ValueError(f"unknown stock account {owner!r}")
    return owner if owner == "osprey" else f"{owner}:{user_key}"


def split_key(key: str) -> tuple[str, str | None]:
    """cache_key's inverse: (owner, user key); the user key is None for Osprey's shared account."""
    if key == "osprey":
        return "osprey", None
    owner, _, user_key = key.partition(":")
    if owner not in OWNER_NAME or owner == "osprey" or not user_key:
        raise ValueError(f"unknown stock account {key!r}")
    return owner, user_key


def lock_key(key: str) -> str:
    """The lock (accounts.account_lock) held while one paper account's cash or shares are checked and spent: hand
    orders, stock mixes' decisions and legs, and the mix checks. `key` is cache_key's."""
    return f"stocks:{key}"


SIGN_IN_AGAIN = "Sign in to Alpaca again in Account."


def broker_for(session: Session, user_key: str) -> tuple[str, Broker]:
    """Which stock account a customer's new stock orders, mixes, rules and recurring buys go to, and its broker: their
    own real-money account while real money is on for them (realmoney.is_on), else their paper account (paper_for)."""
    svc = get_stocks()
    if svc.osprey is None:
        raise ApiError(503, "stocks_off", OFF)
    if realmoney.is_on(session, user_key):
        return realmoney.OWNER, broker_at(session, realmoney.OWNER, user_key)
    return paper_for(session, user_key)


def check_paper(user_key: str) -> None:
    """Refuses a paper account on a person's own book, which is real money only (pretend.py)."""
    if not get_settings().pretend_money and not accounts.is_paper(user_key):
        raise ApiError(403, "real_money_needed", REAL_MONEY_NEEDED)


def paper_for(session: Session, user_key: str) -> tuple[str, Broker]:
    """Whose paper account a customer's stock orders go to, and its broker: their own if connected, else Osprey's.
    A connection that can't be used (the token can't be read) raises 503 broker_signin: an order never lands in
    another account than the one the customer connected. Never the real-money account."""
    from .connections import connected

    svc = get_stocks()
    if svc.osprey is None:
        raise ApiError(503, "stocks_off", OFF)
    check_paper(user_key)
    if connected(session, user_key):
        return "own", broker_at(session, "own", user_key)
    if accounts.is_paper(user_key):  # never Osprey's shared account: people would see each other's shares
        raise ApiError(403, "paper_account_needed", PAPER_NEEDED)
    return "osprey", svc.osprey


def broker_at(session: Session, owner: str, user_key: str) -> Broker:
    """The broker of one stock account: Osprey's shared Demo paper account ("osprey"), the customer's own paper
    account ("own") or the user's own real-money account ("real": realmoney.broker, with real money on, else 503
    real_money_off), with no fallback to another (a stock mix keeps the account it started on)."""
    from .connections import own_broker

    svc = get_stocks()
    if svc.osprey is None:
        raise ApiError(503, "stocks_off", OFF)
    if owner == "osprey":
        return svc.osprey
    if owner == realmoney.OWNER:
        return realmoney.broker(session, user_key)
    if owner != "own":
        raise ValueError(f"unknown stock account {owner!r}")
    own = own_broker(session, user_key)
    if own is None:
        raise ApiError(503, "broker_signin", SIGN_IN_AGAIN)
    return own


def broker_of(session: Session, order: StockOrder) -> Broker | None:
    """The broker an order was sent to, to follow it, or None if it can no longer be reached (stocks off,
    disconnected, or real money no longer set up). Never another account's."""
    from .connections import own_broker

    if order.owner == "osprey":
        return get_stocks().osprey
    if order.owner == "own":
        return own_broker(session, order.user_key)
    if order.owner == realmoney.OWNER:
        return realmoney.follower(session, order.user_key)
    return None


# --- reading ---

def market_json(clock: MarketClock) -> dict[str, Any]:
    return {"isOpen": clock.is_open, "nextOpen": iso(clock.next_open), "nextClose": iso(clock.next_close)}


def quote_json(symbol: str, name: str, q: StockQuote | None) -> dict[str, Any]:
    return {"symbol": symbol, "name": name, "kind": stocklevels.kind_of(symbol, name),
            "price": float(q.price) if q else None,
            "prevClose": float(q.prev_close) if q and q.prev_close is not None else None,
            "at": iso(q.at) if q else None}


def account_json(session: Session, user: User, now: datetime) -> dict[str, Any]:
    """The stock account new orders go to (broker_for), as the broker has it. `freeCash` is what a hand buy may spend
    (stockmix.free_cash), and each position's `inMixesQty` the shares the books of stock mixes and rules hold in it
    (on the shared Demo account, everyone's)."""
    from . import stockmix

    svc = get_stocks()
    owner, broker = broker_for(session, user.key)
    key = cache_key(owner, user.key)
    h = svc.holdings(key, broker, now)
    assets = svc.assets(now)
    positions = sorted(h.positions, key=lambda p: -p.market_value)
    free, mixed = stockmix.free_cash(session, key, h.account.cash), stockmix.in_mixes(session, key)
    return {
        "broker": broker.name, "owner": owner, "ownerName": OWNER_NAME[owner],
        "cash": _f(h.account.cash), "freeCash": _f(max(free.free, Decimal(0))), "equity": _f(h.account.equity),
        "positions": [{"symbol": p.symbol, "name": a.name if (a := assets.get(p.symbol)) else p.symbol,
                       "qty": float(p.qty), "inMixesQty": float(min(mixed.get(p.symbol, Decimal(0)), p.qty)),
                       "valueUsd": _f(p.market_value), "avgPrice": float(p.avg_price),
                       "price": float(p.price), "gainUsd": _f(p.unrealized_pl)} for p in positions],
        "market": market_json(svc.clock(now)),
    }


def history_json(moves: list[Move]) -> list[dict[str, Any]]:
    return [{"id": m.id, "day": m.day.isoformat(), "kind": m.kind, "symbol": m.symbol,
             "qty": None if m.qty is None else float(m.qty), "usd": None if m.usd is None else _f(m.usd)}
            for m in moves]


def _f(d: Decimal) -> float:
    return float(d.quantize(Decimal("0.01")))


def traded_today_cents(session: Session, user_key: str, now: datetime) -> int:
    """Dollars of stock orders sent today (UTC) that the broker didn't refuse: they count toward your most per day."""
    day = datetime.combine(now.date(), time(0), now.tzinfo)
    return int(session.scalar(select(func.coalesce(func.sum(StockOrder.usd_cents), 0)).where(
        StockOrder.user_key == user_key, StockOrder.at >= day,
        StockOrder.status.not_in(("rejected", "failed")))) or 0)


# --- placing an order ---

def place(session: Session, user: User, symbol: str, side: str, usd_cents: int, sell_all: bool,
          now: datetime, label: str = "Sent", *, account: str | None = None,
          real_money: bool | None = None) -> StockOrder:
    """Checks a hand order and sends it. Raises ApiError (400) with a plain reason when it isn't sent. Holds the stock
    account's lock from the checks to the send: a buy spends only free cash and a sell only free shares, which stock
    mixes and other orders on the same account (every Demo customer's, on Osprey's) can't take at the same time.
    `account`: None for an order by hand (where broker_for sends it now); "real" or "paper" for a recurring buy's run,
    which keeps the account it was set up in. `real_money`: whether the app showed REAL MONEY for it
    (realmoney.check_choice; None: not asked)."""
    if account is None:
        owner, broker = broker_for(session, user.key)
    elif account == realmoney.OWNER:
        owner, broker = account, broker_at(session, account, user.key)
    else:
        owner, broker = paper_for(session, user.key)
    realmoney.check_choice(session, user.key, owner, real_money)
    with accounts.account_lock(lock_key(cache_key(owner, user.key))):
        return _place(session, user, owner, broker, symbol, side, usd_cents, sell_all, now, label)


def _place(session: Session, user: User, owner: str, broker: Broker, symbol: str, side: str, usd_cents: int,
           sell_all: bool, now: datetime, label: str = "Sent") -> StockOrder:
    from . import stockmix
    from .trading.execute import traded_today_cents as all_traded_today  # crypto and stocks

    svc = get_stocks()
    key = cache_key(owner, user.key)
    asset = svc.asset(symbol, now)
    if asset is None:
        raise bad_request("unknown_stock", "That stock can't be traded here.")
    if sell_all and side != "sell":
        raise bad_request("bad_order", "Only a sell can be for everything you hold.")
    if kill_switch_on(session):
        raise bad_request("kill_switch", "Trading is on hold for everyone while we check something. "
                                         "Nothing was traded.")
    profile = stocklevels.get_profile(session, user.key)
    if stocklevels.counts_orders(profile, now):  # Training wheels: count your orders as the broker has them now
        sync_orders(session, now, user.key)
    stocklevels.check_kind(session, profile, user.key, asset, side, now)  # locked, one_a_day
    try:
        h = svc.holdings(key, broker, now, fresh=True)
    except BrokerError as e:
        raise ApiError(503, "broker_unavailable", e.message) from None
    qty = None
    if side == "buy":
        if usd_cents < MIN_ORDER_CENTS:
            raise bad_request("too_small", "The smallest order is $1.")
        free = stockmix.free_cash(session, key, h.account.cash)
        if usd_cents > to_cents(max(free.free, Decimal(0))):
            if free.mixes <= 0 and free.waiting <= 0:
                raise bad_request("not_enough_cash", f"You have ${h.account.cash:,.2f} of stock cash, so this buy "
                                                     "wasn't sent. (Stocks use cash only, never borrowed money.)")
            raise bad_request("not_enough_cash", f"You have {_m(to_cents(max(free.free, Decimal(0))))} of stock cash "
                                                 f"free, so this buy wasn't sent. ({free.kept_text()})")
    else:
        pos = next((p for p in h.positions if p.symbol == asset.symbol), None)
        if pos is None or pos.qty <= 0:
            raise bad_request("nothing_to_sell", f"You don't hold any {asset.symbol}.")
        mixed = min(stockmix.in_mixes(session, key).get(asset.symbol, Decimal(0)), pos.qty)
        waiting = stockmix.waiting_hand_sells(session, key, asset.symbol, pos.price)
        if mixed <= 0 and waiting <= 0:  # nothing else holds a claim on these shares
            free_qty = pos.qty
            if sell_all:
                qty, usd_cents = pos.qty, to_cents(pos.market_value)
            elif usd_cents < MIN_ORDER_CENTS:
                raise bad_request("too_small", "The smallest order is $1.")
            elif usd_cents > to_cents(pos.market_value):
                raise bad_request("over_holding", f"You hold about ${pos.market_value:,.2f} of {asset.symbol}. "
                                                  "Sell that much or less, or use Sell all.")
        else:
            free_qty = max(pos.qty - mixed - waiting, Decimal(0)).quantize(BILLIONTH, ROUND_DOWN)
            free_cents = to_cents(free_qty * pos.price)
            said = _free_shares_text(asset.symbol, owner, pos.qty, mixed, waiting, free_qty, free_cents)
            if free_cents < MIN_ORDER_CENTS:
                raise bad_request("in_mixes", said)
            if sell_all:
                qty, usd_cents = free_qty, free_cents
            elif usd_cents < MIN_ORDER_CENTS:
                raise bad_request("too_small", "The smallest order is $1.")
            elif usd_cents > free_cents:
                raise bad_request("over_holding", said)
        if qty is None:  # by shares, not dollars: a lower fill price must not sell more than are free (or held)
            want = Decimal(usd_cents) / 100 / pos.price if pos.price > 0 else free_qty
            qty = min(want, free_qty).quantize(BILLIONTH, ROUND_DOWN)
    if side == "buy":
        stocklevels.check_size(session, profile, user.key, owner, asset, usd_cents, h, now)  # holding_cap
    if user.max_per_trade_cents is not None and usd_cents > user.max_per_trade_cents:
        raise bad_request("over_trade_limit", f"This trade is over your limit of {_m(user.max_per_trade_cents)} "
                                              "per trade.")
    if user.max_per_day_cents is not None:
        today = all_traded_today(session, user.key, now)
        if today + usd_cents > user.max_per_day_cents:
            raise bad_request("over_day_limit", f"This trade would go past your limit of "
                                                f"{_m(user.max_per_day_cents)} a day ({_m(today)} traded today).")
    try:
        order, sent = send(session, user.key, owner, broker, asset.symbol, side, usd_cents, qty, now)
    except realmoney.Refused as e:  # a real-money cap, or real money isn't on for it
        raise bad_request(e.code, e.message) from None
    except MaybeSent:  # it may be at Alpaca, and fill: never "said no", and trying again could buy twice
        raise bad_request("real_money_unsure" if owner == realmoney.OWNER else "broker_unsure", MAYBE_SENT) from None
    except BrokerError as e:
        raise bad_request("broker_said_no", e.message) from None
    word = "buy" if side == "buy" else "sell"
    amount = _m(usd_cents) + " of" if side == "buy" else f"about {_m(usd_cents)} of"  # a sell goes by shares
    what = f"{word} {'all your' if sell_all else amount} {asset.symbol}"
    when = "It fills at the market price." if order.market_open else (
        "The market is closed, so it waits and fills when the market opens.")
    ledger.add_entry(session, user_key=user.key, kind="stock_order", now=now, title=f"{label}: {what}",
                     detail=f"A market order to {broker.name} ({OWNER_NAME[owner]}). {when}",
                     amount_cents=usd_cents, ref_id=order.id)
    record(session, order, sent, now)
    session.commit()
    return order


def _free_shares_text(symbol: str, owner: str, held: Decimal, mixed: Decimal, waiting: Decimal, free: Decimal,
                      free_cents: int) -> str:
    """Like "You hold 3.2 BND; 2.0 of it is in your stock mixes and rules. You can sell up to 1.2 (about $86.40)."."""
    where = ("in stock mixes and rules on the shared Demo account" if owner == "osprey" else
             "in your stock mixes and rules")
    parts = [f"{shares_text(mixed)} of it is {where}"] if mixed > 0 else []
    if waiting > 0:
        parts.append(f"{shares_text(waiting)} is in sells still waiting to fill")
    if free_cents < MIN_ORDER_CENTS:
        return f"You hold {shares_text(held)} {symbol}; {' and '.join(parts)}, so there's none to sell by hand."
    return (f"You hold {shares_text(held)} {symbol}; {' and '.join(parts)}. You can sell up to {shares_text(free)} "
            f"(about {_m(free_cents)}).")


def shares_text(q: Decimal) -> str:
    """3.2, 2.0, 0.123456: at most six decimals, at least one."""
    text = f"{q.quantize(Decimal('0.000001'), ROUND_DOWN).normalize():f}"
    return text if "." in text else text + ".0"


def send(session: Session, user_key: str, owner: str, broker: Broker, symbol: str, side: str, usd_cents: int,
         qty: Decimal | None, now: datetime, order_id: str | None = None,
         mix: tuple[str, str] | None = None) -> tuple[StockOrder, Order]:
    """Records an order that passed its checks and sends it: in dollars, or in shares when `qty` is given. The row
    is committed before the broker is asked, so a lost answer is matched back by its id (sync_orders) and the order
    is never sent again. `mix` (subscription id, rebalance id) links a stock mix's leg (StockMixOrder) in the same
    commit. Returns the row and the broker's answer; raises BrokerError once the row says what happened (lost, or a
    server error: "unknown", matched back by sync_orders, raising MaybeSent; refused: "rejected", with its Activity).

    Every order passes here, so the real-money checks are here (realmoney.check_send): an order that may not go to
    this broker raises realmoney.Refused before anything is recorded (a paper account's order never reaches the live
    broker, nor a real-money order anyone's but the owner's with real money on); a real-money buy over a cap is
    recorded as refused ("rejected", with its Activity), never sent, and raises realmoney.Refused (code
    real_money_cap). Sells are never capped."""
    refusal = realmoney.check_send(session, user_key, owner, broker, side, usd_cents, now)
    svc = get_stocks()
    try:
        is_open = svc.clock(now).is_open
    except BrokerError:
        is_open = True  # unknown: Alpaca still queues an order placed while closed
    order = StockOrder(id=order_id or new_id(), user_key=user_key, owner=owner, at=now,
                       broker=broker.name if owner == realmoney.OWNER and broker.name != "Alpaca" else "alpaca",
                       symbol=symbol, side=side, usd_cents=usd_cents, qty=qty,
                       status="sending" if refusal is None else "rejected", market_open=is_open, updated_at=now)
    session.add(order)
    if mix is not None:
        session.add(StockMixOrder(order_id=order.id, subscription_id=mix[0], rebalance_id=mix[1]))
    session.commit()  # recorded before it is sent
    if refusal is not None:  # over a real-money cap: never sent
        _not_traded(session, order, now, refusal)
        session.commit()
        raise realmoney.Refused(403, "real_money_cap", refusal)
    try:
        sent = broker.place_order(order.id, symbol, side,  # type: ignore[arg-type]
                                  notional=None if qty is not None else Decimal(usd_cents) / 100, qty=qty)
    except BrokerError as e:  # no answer, or a server error (5xx): it may have been placed, so it is matched back
        order.status, order.updated_at = ("unknown" if unsure(e) else "rejected"), now
        if order.status == "rejected":
            _not_traded(session, order, now, e.message)
        session.commit()
        if order.status == "unknown":
            raise MaybeSent(e.status, e.message) from None
        raise
    finally:
        svc.forget_holdings(cache_key(owner, user_key))
    return order, sent


def unsure(e: BrokerError) -> bool:
    """An order the broker may have taken all the same: its answer was lost (0) or was a server error (5xx)."""
    return e.status == 0 or e.status >= 500


class MaybeSent(BrokerError):
    """send's order may be at the broker all the same (unsure): kept as "unknown" and matched back by its id."""


# --- matching orders back (the broker's records win) ---

def sync_orders(session: Session, now: datetime, user_key: str | None = None) -> None:
    """Copies the broker's status and fill onto each order not yet final, and writes Activity when one ends.
    An order whose answer was lost is looked up by its id; one the broker never got is marked failed."""
    if not get_stocks().on:
        return
    q = select(StockOrder).where(StockOrder.status.not_in(tuple(FINAL) + ("failed",)))
    if user_key is not None:
        q = q.where(StockOrder.user_key == user_key)
    for order in list(session.scalars(q.order_by(StockOrder.at).limit(50))):
        broker = broker_of(session, order)
        if broker is None:
            continue
        try:
            o = broker.order(order.id)
        except BrokerError as e:
            log.warning("stock order %s: %s", order.id, e.message)
            continue
        if o is None:
            if now - order.at <= timedelta(minutes=5):
                continue
            if order.status in stocklevels.UNSURE:
                order.status, order.updated_at = "failed", now
                _not_traded(session, order, now, "It never reached the broker.")
            else:  # it reached a broker, but not the account connected now: another paper account was connected
                untrack(session, order, now, NOT_FOUND_REAL if order.owner == realmoney.OWNER else NOT_CONNECTED)
            continue
        _update(session, order, o.status, o.filled_qty, o.filled_avg_price, now)
    session.commit()


DISCONNECTED = ("You disconnected the paper account it was sent to, so Osprey no longer follows it. If it fills, "
                "it shows in that account at Alpaca.")
NOT_CONNECTED = ("The paper account it was sent to isn't the one connected now, so Osprey no longer follows it. If "
                 "it fills, it shows in that account at Alpaca.")
DISCONNECTED_REAL = ("Your real-money stock account isn't the one it was sent to any more, so Osprey no longer "
                     "follows it. If it fills, it shows in that account at your broker.")
NOT_FOUND_REAL = ("Your broker no longer finds it in your real-money account, so Osprey no longer follows it. Check "
                  "your orders there.")


def untrack(session: Session, order: StockOrder, now: datetime, reason: str) -> None:
    """An order not final yet in a paper account Osprey can't reach any more: cancelled here, so no cash or shares
    stay kept for it, with a line in Activity. Does not commit."""
    order.status, order.updated_at = "canceled", now
    word = "buy" if order.side == "buy" else "sell"
    line, why = _mix_note(session, order)
    ledger.add_entry(session, user_key=order.user_key, kind="stock_order", now=now,
                     title=f"No longer followed: {word} {_m(order.usd_cents)} of {order.symbol}",
                     detail=reason + line, amount_cents=order.usd_cents, ref_id=order.id, why=why)


def untrack_own(session: Session, user_key: str, now: datetime) -> None:
    """The customer's own paper account is being disconnected: its orders not final yet are no longer followed.
    Does not commit; hold the account's lock."""
    _untrack_all(session, "own", user_key, now, DISCONNECTED)


def untrack_real(session: Session, user_key: str, now: datetime) -> None:
    """A customer's live connection is being disconnected (connections.disconnect_live): its orders not final yet are
    no longer followed. Does not commit; hold the account's lock."""
    _untrack_all(session, realmoney.OWNER, user_key, now, DISCONNECTED_REAL)


def _untrack_all(session: Session, owner: str, user_key: str, now: datetime, reason: str) -> None:
    for order in list(session.scalars(select(StockOrder).where(
            StockOrder.owner == owner, StockOrder.user_key == user_key,
            StockOrder.status.not_in(stocklevels.NOT_OPEN)))):
        untrack(session, order, now, reason)


def record(session: Session, order: StockOrder, sent: Order, now: datetime) -> None:
    """Copies the broker's answer to a just-sent order onto it (Activity when it is final). Does not commit."""
    _update(session, order, sent.status, sent.filled_qty, sent.filled_avg_price, now)


def _update(session: Session, order: StockOrder, status: str, filled_qty: Decimal, price: Decimal | None,
            now: datetime) -> None:
    if status == order.status and filled_qty == (order.filled_qty or 0):
        return
    order.status, order.filled_qty, order.filled_price, order.updated_at = status, filled_qty, price, now
    if status not in FINAL:
        return
    get_stocks().forget_holdings(cache_key(order.owner, order.user_key))
    if filled_qty > 0 and price is not None:
        _filled(session, order, filled_qty, price, now, part=status != "filled")
    else:
        _not_traded(session, order, now, f"The broker {'refused' if status == 'rejected' else status} it.")


def _filled(session: Session, order: StockOrder, qty: Decimal, price: Decimal, now: datetime, part: bool) -> None:
    cents = to_cents((qty * price).quantize(Decimal("0.01")))
    verb = "Bought" if order.side == "buy" else "Sold"
    title = f"{verb} {_m(cents)} of {order.symbol}"
    shares = f"{qty.quantize(Decimal('0.000001'), ROUND_DOWN).normalize():f}"
    if order.owner == realmoney.OWNER:
        detail = (f"{shares} {order.symbol} at ${price:,.2f}, in your real-money account at "
                  f"{'Alpaca' if order.broker == 'alpaca' else order.broker}.")
    else:
        detail = f"{shares} {order.symbol} at ${price:,.2f}, no fee (Alpaca paper, {OWNER_NAME[order.owner].lower()})."
    if part:
        detail += " Only part of the order filled before the market closed; the rest was cancelled."
    line, why = _mix_note(session, order)
    ledger.add_entry(session, user_key=order.user_key, kind=f"stock_{order.side}", now=now, title=title,
                     detail=detail + line, amount_cents=cents, ref_id=order.id, why=why)
    if not order.market_open:  # it waited for the open: say so, since the app may be closed by then
        ledger.add_inbox(session, user_key=order.user_key, kind="stock_fill", now=now, title=title,
                         body=f"Your order waited for the market to open. {detail}", dedupe_key=f"stock:{order.id}")


def _not_traded(session: Session, order: StockOrder, now: datetime, reason: str) -> None:
    word = "buy" if order.side == "buy" else "sell"
    line, why = _mix_note(session, order)
    ledger.add_entry(session, user_key=order.user_key, kind="blocked", now=now,
                     title=f"Not traded: {word} {_m(order.usd_cents)} of {order.symbol}", detail=reason + line,
                     amount_cents=order.usd_cents, ref_id=order.id, why=why)


def _mix_note(session: Session, order: StockOrder) -> tuple[str, str | None]:
    """For a stock mix's order: " Steady mix: monthly rebalance." and the decision's full why. Else ("", None)."""
    from . import stockmix

    note = stockmix.order_note(session, order.id)
    return ("", None) if note is None else (f" {note[0]}", note[1])


def _m(cents: int) -> str:
    return f"${cents / 100:,.2f}"


scheduler.register("stock_orders", 60, sync_orders)
