"""Warm-up history from Coinbase's free public REST candles (no keys)."""

from __future__ import annotations

import logging
import time
from collections.abc import Callable
from datetime import UTC, datetime

import httpx
from osprey_strategies import Bar

from .bars import STEP

CANDLES_URL = "https://api.exchange.coinbase.com/products/{product}/candles"
MAX_CANDLES = 300  # Coinbase's limit per request
log = logging.getLogger(__name__)


class NotListed(Exception):
    """Coinbase does not list this product."""


def product(coin: str) -> str:
    return f"{coin}-USD"


def _iso(t: int) -> str:
    return datetime.fromtimestamp(t, UTC).isoformat()


def fetch_candles(client: httpx.Client, coin: str, start: int, end: int, pause: Callable[[], None]) -> list[Bar]:
    """Closed 5-minute bars with start in [start, end), oldest first. Raises NotListed for an unknown product."""
    bars: dict[int, Bar] = {}
    chunk = start
    while chunk < end:
        last = min(chunk + (MAX_CANDLES - 1) * STEP, end - STEP)
        params: dict[str, str | int] = {"granularity": STEP, "start": _iso(chunk), "end": _iso(last)}
        response = client.get(CANDLES_URL.format(product=product(coin)), params=params)
        if response.status_code in (400, 404):
            raise NotListed(product(coin))
        response.raise_for_status()
        for t, low, high, open_, close, _volume in response.json():  # newest first
            if start <= t < end:
                bars[int(t)] = Bar(int(t), float(open_), float(high), float(low), float(close))
        chunk = last + STEP
        pause()
    return [bars[t] for t in sorted(bars)]


def fetch_history(
    client: httpx.Client,
    coins: list[str],
    hours: int,
    boundary: int,
    pause: Callable[[], None] = lambda: time.sleep(0.2),
    tries: int = 3,
) -> tuple[dict[str, list[Bar]], list[str]]:
    """`hours` of closed bars before `boundary` per coin, and the coins Coinbase doesn't list.
    A coin that keeps failing for another reason starts with no history (logged) and fills up live."""
    start = boundary - (hours + 1) * 3600  # an hour extra, so the oldest bar the strategy needs is there
    history: dict[str, list[Bar]] = {}
    missing: list[str] = []
    for coin in coins:
        for attempt in range(1, tries + 1):
            try:
                history[coin] = fetch_candles(client, coin, start, boundary, pause)
                break
            except NotListed:
                log.warning("Coinbase does not list %s; %s is left out", product(coin), coin)
                missing.append(coin)
                break
            except (httpx.HTTPError, ValueError) as exc:
                log.warning("Warm-up for %s failed (try %d of %d): %s", coin, attempt, tries, type(exc).__name__)
                pause()
        else:
            log.warning("No warm-up history for %s; it fills up from live bars", coin)
    return history, missing
