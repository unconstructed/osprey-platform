"""Live prices from Coinbase's free public data, behind an injectable feed.

- Every 15 s one call lists every spot product on Coinbase (Advanced Trade's public products endpoint: no key) with
  its last price. The online <COIN>-USD markets are the coins Demo trades (with Coinbase's name for each), and their
  prices are the quotes. A failed call keeps the last list and quotes; until the first list arrives the featured
  coins (packages/shared/coins.json) stand in.
- 5-minute candles (Coinbase Exchange, one coin a call) only for the coins that need them: the featured coins and any
  coin a rule reads. A coin's history over a day, week, month or year for the app's charts is fetched when asked
  and kept a while.

Everything is in memory. Tests inject a fake feed.
"""

import logging
import re
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any, Protocol

import httpx

from . import scheduler
from .risklevels import CASH, COIN_NAMES, TRADE_COINS

log = logging.getLogger(__name__)

COINBASE = "https://api.exchange.coinbase.com"  # candles, one coin a call
PRODUCTS = "https://api.coinbase.com/api/v3/brokerage/market/products"  # every product and its price, one call
PAGE = 250  # products asked per page; pages are read until one comes back short
MAX_PAGES = 20
STALE_SECONDS = 90
BAR_SECONDS = 300
# New coins backfilled per candles job (each takes about 7 calls); the rest wait for the next job.
BACKFILLS_PER_RUN = 3
OFFLINE = "Live prices are offline, so nothing was traded."
_SYMBOL = re.compile(r"^[A-Z0-9]{1,15}$")
# A chart's ranges: how far back, the seconds between points (Coinbase allows 60, 300, 900, 3600, 21600 and 86400)
# and how long a fetched history is kept before Coinbase is asked again.
HISTORY_RANGES: dict[str, tuple[int, int, int]] = {
    "1d": (86_400, 300, 60),
    "1w": (7 * 86_400, 3600, 600),
    "1m": (30 * 86_400, 21_600, 1800),
    "1y": (365 * 86_400, 86_400, 21_600),
}


@dataclass(frozen=True)
class Quote:
    price: Decimal
    at: datetime


@dataclass(frozen=True)
class Listing:
    """One coin Coinbase trades against US dollars, with its last price."""

    coin: str
    name: str
    price: Decimal
    step: Decimal | None = None  # the smallest part of the coin an order can be for


@dataclass(frozen=True)
class Candle:
    """One bar (5 minutes unless asked otherwise); `t` is its start in unix seconds (same fields as
    osprey_strategies.base.Bar)."""

    t: int
    open: float
    high: float
    low: float
    close: float


class PriceFeed(Protocol):
    def listings(self) -> list[Listing]: ...

    def candles(self, coin: str, start: datetime, end: datetime, granularity: int = BAR_SECONDS) -> list[Candle]: ...


def usd_listings(products: list[dict[str, Any]]) -> list[Listing]:
    """The online spot <COIN>-USD products that trade, from Coinbase's product list (the cash and any product without
    a positive price left out)."""
    out: dict[str, Listing] = {}
    for p in products:
        if not isinstance(p, dict) or str(p.get("quote_currency_id", "")).upper() != "USD":
            continue
        if str(p.get("product_type", "SPOT")).upper() != "SPOT" or str(p.get("status", "")).lower() != "online":
            continue
        if p.get("is_disabled") or p.get("trading_disabled") or p.get("cancel_only"):
            continue
        coin = str(p.get("base_currency_id", "")).upper()
        if not _SYMBOL.match(coin) or coin == CASH or p.get("product_id") != f"{coin}-USD":
            continue
        try:
            price = Decimal(str(p.get("price", "")))
        except InvalidOperation:
            continue
        if not price.is_finite() or price <= 0:
            continue
        out[coin] = Listing(coin, str(p.get("base_name") or coin).strip() or coin, price,
                            _step(p.get("base_increment")))
    return list(out.values())


def _step(value: Any) -> Decimal | None:
    try:
        d = Decimal(str(value))
    except InvalidOperation:
        return None
    return d if d.is_finite() and d > 0 else None


class CoinbaseFeed:
    def __init__(self, client: httpx.Client | None = None) -> None:
        self.client = client or httpx.Client(timeout=10, headers={"User-Agent": "osprey-alpha"})

    def listings(self) -> list[Listing]:
        """Every online <COIN>-USD spot market and its price: one call a page (Coinbase caches these for a second)."""
        products: dict[str, dict[str, Any]] = {}
        for page in range(MAX_PAGES):
            r = self.client.get(PRODUCTS, params={"product_type": "SPOT", "limit": PAGE, "offset": page * PAGE})
            r.raise_for_status()
            got = [p for p in r.json().get("products") or [] if isinstance(p, dict)]
            new = {str(p.get("product_id")): p for p in got if str(p.get("product_id")) not in products}
            products |= new
            if len(got) < PAGE or not new:  # the last page, or a page that repeats (offset not honoured)
                break
        return usd_listings(list(products.values()))

    def candles(self, coin: str, start: datetime, end: datetime, granularity: int = BAR_SECONDS) -> list[Candle]:
        time.sleep(0.15)  # stay well under Coinbase's public rate limit
        r = self.client.get(f"{COINBASE}/products/{coin}-USD/candles", params={
            "granularity": granularity, "start": start.isoformat(), "end": end.isoformat()})
        r.raise_for_status()
        # rows: [time, low, high, open, close, volume], newest first
        return sorted((Candle(int(t), float(o), float(h), float(lo), float(c)) for t, lo, h, o, c, _v in r.json()),
                      key=lambda b: b.t)

    def quoter(self) -> Callable[[str], Decimal]:
        """A coin's price on Coinbase, for the owner's command-line checks: the list is read once, on the first ask;
        a coin it doesn't hold raises KeyError."""
        got: dict[str, Decimal] = {}

        def quote(coin: str) -> Decimal:
            if not got:
                got.update({li.coin: li.price for li in self.listings()})
            return got[coin]
        return quote


class PriceService:
    """`featured`: the coins shown first and always given candles; until Coinbase's list arrives, the coins traded."""

    def __init__(self, feed: PriceFeed, featured: tuple[str, ...] = TRADE_COINS,
                 keep_bars: int = 2100, backfill_hours: int = 170) -> None:
        self.feed, self.featured = feed, featured
        self.keep_bars, self.backfill_hours = keep_bars, backfill_hours
        self._names: dict[str, str] = {c: COIN_NAMES.get(c, c) for c in featured}  # the coins traded, in order
        self._quotes: dict[str, Quote] = {}
        self._steps: dict[str, Decimal] = {}
        self._bars: dict[str, list[Candle]] = {}
        self._candle_coins: dict[str, None] = dict.fromkeys(featured)  # coins given candles, in order
        self._history: dict[tuple[str, str], tuple[datetime, list[tuple[int, float]]]] = {}
        self._lock = threading.Lock()

    # --- the coins ---

    @property
    def coins(self) -> tuple[str, ...]:
        """The coins Demo trades (not the cash): the featured ones Coinbase lists, then the rest by symbol."""
        return tuple(self._names)

    def names(self) -> dict[str, str]:
        """Each coin traded and its name, in the order of `coins`."""
        return dict(self._names)

    def listed(self, coin: str) -> bool:
        """A coin Demo can trade now (the cash isn't one)."""
        return coin in self._names

    def step(self, coin: str) -> Decimal | None:
        """The smallest part of `coin` an order at Coinbase can be for, or None when Coinbase hasn't said."""
        return self._steps.get(coin)

    # --- updating (scheduler jobs) ---

    def refresh_quotes(self, now: datetime) -> None:
        """One call to Coinbase: the coins listed and every one's price. A failed or empty answer changes nothing."""
        try:
            got = self.feed.listings()
        except Exception as e:
            log.warning("listing failed: %s", e)
            return
        if not got:
            log.warning("listing came back empty; kept the last one")
            return
        by_coin = {li.coin: li for li in got}
        order = [c for c in self.featured if c in by_coin] + sorted(c for c in by_coin if c not in self.featured)
        with self._lock:
            for li in got:
                self._quotes[li.coin] = Quote(Decimal(li.price), now)
            self._steps = {li.coin: li.step for li in got if li.step is not None}
            self._names = {c: by_coin[c].name for c in order}

    def refresh_candles(self, now: datetime) -> None:
        """Adds closed 5-minute bars for the coins given candles; a coin's first call backfills `backfill_hours`. A coin
        Coinbase no longer lists leaves the set (and its bars go)."""
        with self._lock:
            for coin in [c for c in self._candle_coins if c not in self._names]:
                del self._candle_coins[coin]
                self._bars.pop(coin, None)
        backfills = 0
        for coin in list(self._candle_coins):
            if coin not in self.featured and coin not in self._bars:  # a first backfill of a coin a rule or chart asked
                # for: a few a run, so the one scheduler thread (and the 15-second price refresh) never waits long
                if backfills >= BACKFILLS_PER_RUN:
                    continue
                backfills += 1
            self._refresh_candles(coin, now)

    def _refresh_candles(self, coin: str, now: datetime) -> None:
        end_t = int(now.timestamp()) // BAR_SECONDS * BAR_SECONDS  # bars starting before this are closed
        have = self._bars.get(coin, [])
        start_t = have[-1].t + BAR_SECONDS if have else end_t - self.backfill_hours * 3600
        new: list[Candle] = []
        try:
            while start_t < end_t:  # Coinbase returns at most 300 bars per call
                chunk_end = min(end_t, start_t + 299 * BAR_SECONDS)
                got = self.feed.candles(coin, _utc(start_t), _utc(chunk_end))
                new += [b for b in got if start_t <= b.t < end_t]
                start_t = chunk_end + BAR_SECONDS
        except Exception as e:
            log.warning("candles %s failed: %s", coin, e)
        if new:
            self.add_candles(coin, new)

    def set_quote(self, coin: str, price: Decimal, at: datetime) -> None:
        with self._lock:
            self._quotes[coin] = Quote(Decimal(price), at)

    def add_candles(self, coin: str, bars: list[Candle]) -> None:
        with self._lock:
            merged = {b.t: b for b in self._bars.get(coin, [])} | {b.t: b for b in bars}
            self._bars[coin] = sorted(merged.values(), key=lambda b: b.t)[-self.keep_bars:]

    # --- reading ---

    def quote(self, coin: str) -> Quote | None:
        return self._quotes.get(coin)

    def price(self, coin: str, now: datetime) -> Decimal | None:
        """The latest price if it is at most 90 seconds old, else None (trade must be refused). USDC is 1."""
        if coin == CASH:
            return Decimal(1)
        q = self._quotes.get(coin)
        if q is None or now - q.at > timedelta(seconds=STALE_SECONDS):
            return None
        return q.price

    def latest_prices(self) -> dict[str, Decimal]:
        """Latest price of every coin we have one for, however old (for showing values)."""
        return {c: q.price for c, q in self._quotes.items()}

    def candles(self, coin: str, since_t: int | None = None) -> list[Candle]:
        """Closed 5-minute bars, oldest first. A listed coin not yet given candles is from now on: the next candles job
        (every 5 minutes) backfills its past, never this call (a rule's run makes no call to Coinbase)."""
        if coin != CASH and coin not in self._candle_coins and coin in self._names:
            with self._lock:
                self._candle_coins[coin] = None
        bars = self._bars.get(coin, [])
        return bars if since_t is None else [b for b in bars if b.t >= since_t]

    def history(self, coin: str, span: str, now: datetime) -> list[tuple[int, float]]:
        """(time, closing price) over `span` (a HISTORY_RANGES key), oldest first, ending with the latest quote.
        Fetched from Coinbase and kept a while; when the feed fails, what was kept is used, else it raises."""
        back, step, keep = HISTORY_RANGES[span]
        kept = self._history.get((coin, span))
        if kept is None or (now - kept[0]).total_seconds() >= keep:
            try:
                kept = (now, self._fetch_history(coin, int(now.timestamp()) // step * step - back, back, step))
            except Exception as e:
                log.warning("history %s %s failed: %s", coin, span, e)
                if kept is None:
                    raise
            else:
                with self._lock:
                    self._history[(coin, span)] = kept
        q = self._quotes.get(coin)
        if q is None:
            return list(kept[1])
        at = int(q.at.timestamp())  # the live price closes the line; a bar starting then is still open
        return [p for p in kept[1] if p[0] < at] + [(at, float(q.price))]

    def _fetch_history(self, coin: str, start_t: int, back: int, step: int) -> list[tuple[int, float]]:
        end_t, t = start_t + back, start_t
        bars: dict[int, float] = {}
        while t <= end_t:  # Coinbase returns at most 300 bars per call
            chunk_end = min(end_t, t + 299 * step)
            for b in self.feed.candles(coin, _utc(t), _utc(chunk_end), step):
                if start_t <= b.t <= end_t:
                    bars[b.t] = b.close
            t = chunk_end + step
        return sorted(bars.items())

    def updated_at(self) -> datetime | None:
        return max((q.at for q in self._quotes.values()), default=None)

    def stale(self, now: datetime) -> bool:
        """Prices are offline: a featured coin that is traded has no price at most 90 seconds old. Only the coins in
        use count, never every coin listed."""
        return any(self.price(c, now) is None for c in self.featured if self.listed(c))


def _utc(t: int) -> datetime:
    return datetime.fromtimestamp(t, UTC)


_service: PriceService | None = None


def get_prices() -> PriceService:
    if _service is None:
        raise RuntimeError("prices not set up; create_app() sets them")
    return _service


def set_prices(p: PriceService) -> None:
    global _service
    _service = p


def tradable(coin: str) -> bool:
    """A coin Demo can buy and sell now: one Coinbase lists against dollars (never the cash)."""
    return get_prices().listed(coin)


scheduler.register("prices", 15, lambda session, now: get_prices().refresh_quotes(now))
scheduler.register("candles", 300, lambda session, now: get_prices().refresh_candles(now))
