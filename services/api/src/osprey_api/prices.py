"""Live prices: quotes every 15 s and 5-minute candles from Coinbase's free public feed, behind an injectable feed.
Also each coin's price history over a day, week, month or year for the app's charts, fetched when asked and kept a
while.

Everything is in memory; candles are backfilled from Coinbase at start. Tests inject a fake feed.
"""

import logging
import threading
import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Protocol

import httpx

from . import scheduler
from .risklevels import CASH, TRADE_COINS

log = logging.getLogger(__name__)

COINBASE = "https://api.exchange.coinbase.com"
STALE_SECONDS = 90
BAR_SECONDS = 300
OFFLINE = "Live prices are offline, so nothing was traded."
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
class Candle:
    """One bar (5 minutes unless asked otherwise); `t` is its start in unix seconds (same fields as
    osprey_strategies.base.Bar)."""

    t: int
    open: float
    high: float
    low: float
    close: float


class PriceFeed(Protocol):
    def quote(self, coin: str) -> Decimal: ...

    def candles(self, coin: str, start: datetime, end: datetime, granularity: int = BAR_SECONDS) -> list[Candle]: ...


class CoinbaseFeed:
    def __init__(self, client: httpx.Client | None = None) -> None:
        self.client = client or httpx.Client(base_url=COINBASE, timeout=10, headers={"User-Agent": "osprey-alpha"})

    def quote(self, coin: str) -> Decimal:
        r = self.client.get(f"/products/{coin}-USD/ticker")
        r.raise_for_status()
        return Decimal(str(r.json()["price"]))

    def candles(self, coin: str, start: datetime, end: datetime, granularity: int = BAR_SECONDS) -> list[Candle]:
        time.sleep(0.15)  # stay well under Coinbase's public rate limit
        r = self.client.get(f"/products/{coin}-USD/candles", params={
            "granularity": granularity, "start": start.isoformat(), "end": end.isoformat()})
        r.raise_for_status()
        # rows: [time, low, high, open, close, volume], newest first
        return sorted((Candle(int(t), float(o), float(h), float(lo), float(c)) for t, lo, h, o, c, _v in r.json()),
                      key=lambda b: b.t)


class PriceService:
    def __init__(self, feed: PriceFeed, coins: tuple[str, ...] = TRADE_COINS,
                 keep_bars: int = 2100, backfill_hours: int = 170) -> None:
        self.feed, self.coins = feed, coins
        self.keep_bars, self.backfill_hours = keep_bars, backfill_hours
        self._quotes: dict[str, Quote] = {}
        self._bars: dict[str, list[Candle]] = {}
        self._history: dict[tuple[str, str], tuple[datetime, list[tuple[int, float]]]] = {}
        self._lock = threading.Lock()

    # --- updating (scheduler jobs) ---

    def refresh_quotes(self, now: datetime) -> None:
        for coin in self.coins:
            try:
                self.set_quote(coin, self.feed.quote(coin), now)
            except Exception as e:  # one coin failing must not stop the others
                log.warning("quote %s failed: %s", coin, e)

    def refresh_candles(self, now: datetime) -> None:
        """Adds closed 5-minute bars; the first call backfills `backfill_hours`."""
        end_t = int(now.timestamp()) // BAR_SECONDS * BAR_SECONDS  # bars starting before this are closed
        for coin in self.coins:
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
        """Closed 5-minute bars, oldest first."""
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
        return any(self.price(c, now) is None for c in self.coins)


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


scheduler.register("prices", 15, lambda session, now: get_prices().refresh_quotes(now))
scheduler.register("candles", 300, lambda session, now: get_prices().refresh_candles(now))
