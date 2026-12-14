"""Stocks in Demo (docs/stocks-plan.md): prices, search and market hours from Osprey's one price feed, and orders to a
broker through the plug (broker.py). Demo stocks run on an Alpaca paper account, which is the record: cash, holdings
and fills come back from it; Osprey keeps only each order it sent (StockOrder) and its Activity.

Stock cash is the paper account's own, separate from crypto Demo cash (owner, 2026-12-14): nothing moves between them.
Every order passes the same platform and customer checks as a crypto hand trade (kill switch, your limits) first,
and your stock access: the quiz's level or God mode (stocklevels.py; Training wheels until the quiz is taken).
Answers from Alpaca are kept a few seconds, to stay well inside its rate limit (200 requests a minute).
"""

import logging
import threading
from dataclasses import dataclass
from datetime import datetime, time, timedelta
from decimal import ROUND_DOWN, Decimal
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from . import ledger, scheduler, stocklevels
from .broker import FINAL, Asset, Broker, BrokerAccount, BrokerError, Market, MarketClock, Position, StockQuote
from .errors import ApiError, bad_request
from .models import StockOrder, User, iso, kill_switch_on
from .money import MIN_ORDER_CENTS, to_cents

log = logging.getLogger(__name__)

OFF = "Stocks aren't switched on for this server yet."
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
OWNER_NAME = {"osprey": "Osprey's Demo account", "own": "Your own paper account"}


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
    """Whose holdings a kept copy is: Osprey's shared account, or one customer's own."""
    return owner if owner == "osprey" else f"own:{user_key}"


def broker_for(session: Session, user_key: str) -> tuple[str, Broker]:
    """Whose paper account a customer's stock orders go to, and its broker: their own if connected, else Osprey's."""
    from .connections import own_broker

    svc = get_stocks()
    if svc.osprey is None:
        raise ApiError(503, "stocks_off", OFF)
    own = own_broker(session, user_key)
    return ("own", own) if own is not None else ("osprey", svc.osprey)


def broker_of(session: Session, order: StockOrder) -> Broker | None:
    """The broker an order was sent to, or None if it can no longer be reached (stocks off, or disconnected)."""
    from .connections import own_broker

    return get_stocks().osprey if order.owner == "osprey" else own_broker(session, order.user_key)


# --- reading ---

def market_json(clock: MarketClock) -> dict[str, Any]:
    return {"isOpen": clock.is_open, "nextOpen": iso(clock.next_open), "nextClose": iso(clock.next_close)}


def quote_json(symbol: str, name: str, q: StockQuote | None) -> dict[str, Any]:
    return {"symbol": symbol, "name": name, "kind": stocklevels.kind_of(symbol, name),
            "price": float(q.price) if q else None,
            "prevClose": float(q.prev_close) if q and q.prev_close is not None else None,
            "at": iso(q.at) if q else None}


def account_json(session: Session, user: User, now: datetime) -> dict[str, Any]:
    svc = get_stocks()
    owner, broker = broker_for(session, user.key)
    h = svc.holdings(cache_key(owner, user.key), broker, now)
    assets = svc.assets(now)
    positions = sorted(h.positions, key=lambda p: -p.market_value)
    return {
        "broker": broker.name, "owner": owner, "ownerName": OWNER_NAME[owner],
        "cash": _f(h.account.cash), "equity": _f(h.account.equity),
        "positions": [{"symbol": p.symbol, "name": a.name if (a := assets.get(p.symbol)) else p.symbol,
                       "qty": float(p.qty), "valueUsd": _f(p.market_value), "avgPrice": float(p.avg_price),
                       "price": float(p.price), "gainUsd": _f(p.unrealized_pl)} for p in positions],
        "market": market_json(svc.clock(now)),
    }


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
          now: datetime) -> StockOrder:
    """Checks a hand order and sends it. Raises ApiError (400) with a plain reason when it isn't sent."""
    from .trading.execute import traded_today_cents as all_traded_today  # crypto and stocks

    svc = get_stocks()
    owner, broker = broker_for(session, user.key)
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
        h = svc.holdings(cache_key(owner, user.key), broker, now, fresh=True)
    except BrokerError as e:
        raise ApiError(503, "broker_unavailable", e.message) from None
    qty = None
    if side == "buy":
        if usd_cents < MIN_ORDER_CENTS:
            raise bad_request("too_small", "The smallest order is $1.")
        if usd_cents > to_cents(h.account.cash):
            raise bad_request("not_enough_cash", f"You have ${h.account.cash:,.2f} of stock cash, so this buy "
                                                 "wasn't sent. (Stocks use cash only, never borrowed money.)")
    else:
        pos = next((p for p in h.positions if p.symbol == asset.symbol), None)
        if pos is None or pos.qty <= 0:
            raise bad_request("nothing_to_sell", f"You don't hold any {asset.symbol}.")
        if sell_all:
            qty, usd_cents = pos.qty, to_cents(pos.market_value)
        elif usd_cents < MIN_ORDER_CENTS:
            raise bad_request("too_small", "The smallest order is $1.")
        elif usd_cents > to_cents(pos.market_value):
            raise bad_request("over_holding", f"You hold about ${pos.market_value:,.2f} of {asset.symbol}. Sell "
                                              "that much or less, or use Sell all.")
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
        is_open = svc.clock(now).is_open
    except BrokerError:
        is_open = True  # unknown: Alpaca still queues an order placed while closed
    order = StockOrder(user_key=user.key, owner=owner, broker="alpaca", at=now, symbol=asset.symbol, side=side,
                       usd_cents=usd_cents, qty=qty, status="sending", market_open=is_open, updated_at=now)
    session.add(order)
    session.commit()  # recorded before it is sent: a lost answer is matched back by its id (sync_orders)
    try:
        sent = broker.place_order(order.id, asset.symbol, side,  # type: ignore[arg-type]
                                  notional=None if qty is not None else Decimal(usd_cents) / 100, qty=qty)
    except BrokerError as e:
        order.status, order.updated_at = ("unknown" if e.status == 0 else "rejected"), now
        if order.status == "rejected":
            _not_traded(session, order, now, e.message)
        session.commit()
        raise bad_request("broker_said_no", e.message) from None
    finally:
        svc.forget_holdings(cache_key(owner, user.key))
    word = "buy" if side == "buy" else "sell"
    what = f"{word} {'all your' if sell_all else _m(usd_cents) + ' of'} {asset.symbol}"
    when = "It fills at the market price." if is_open else (
        "The market is closed, so it waits and fills when the market opens.")
    ledger.add_entry(session, user_key=user.key, kind="stock_order", now=now, title=f"Sent: {what}",
                     detail=f"A market order to {broker.name} ({OWNER_NAME[owner]}). {when}",
                     amount_cents=usd_cents, ref_id=order.id)
    _update(session, order, sent.status, sent.filled_qty, sent.filled_avg_price, now)
    session.commit()
    return order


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
            if order.status in ("sending", "unknown") and now - order.at > timedelta(minutes=5):
                order.status, order.updated_at = "failed", now
                _not_traded(session, order, now, "It never reached the broker.")
            continue
        _update(session, order, o.status, o.filled_qty, o.filled_avg_price, now)
    session.commit()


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
    detail = f"{shares} {order.symbol} at ${price:,.2f}, no fee (Alpaca paper, {OWNER_NAME[order.owner].lower()})."
    if part:
        detail += " Only part of the order filled before the market closed; the rest was cancelled."
    ledger.add_entry(session, user_key=order.user_key, kind=f"stock_{order.side}", now=now, title=title,
                     detail=detail, amount_cents=cents, ref_id=order.id)
    if not order.market_open:  # it waited for the open: say so, since the app may be closed by then
        ledger.add_inbox(session, user_key=order.user_key, kind="stock_fill", now=now, title=title,
                         body=f"Your order waited for the market to open. {detail}", dedupe_key=f"stock:{order.id}")


def _not_traded(session: Session, order: StockOrder, now: datetime, reason: str) -> None:
    word = "buy" if order.side == "buy" else "sell"
    ledger.add_entry(session, user_key=order.user_key, kind="blocked", now=now,
                     title=f"Not traded: {word} {_m(order.usd_cents)} of {order.symbol}", detail=reason,
                     amount_cents=order.usd_cents, ref_id=order.id)


def _m(cents: int) -> str:
    return f"${cents / 100:,.2f}"


scheduler.register("stock_orders", 60, sync_orders)
