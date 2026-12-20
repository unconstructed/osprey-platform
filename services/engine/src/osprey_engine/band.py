"""The expected band for the live vs backtest check: what a strategy's model account should look like N days after it
starts, from a backtest on past Coinbase candles.

`python -m osprey_engine.band --strategy steady-mix` fetches the candles, backtests the model account on its default
settings (backtest.py: the same Nautilus strategy and 0.3% fee as live), turns its daily returns into 2,000 possible
1-year paths by a stationary block bootstrap (blocks of about 20 days, so calm and wild spells stay together; fixed
seed), and sends the band to the API (POST /internal/bands/{slug}). It uses only candles that closed before `--end`
(default: the start of today, UTC), so a band made before a model account starts never sees its live days.

The band, for each day 1 to 365: the 1st, 5th, 50th and 95th percentile of the return since start, and the 95th
percentile of the worst fall so far. Plus the expected trades and fees per 30 days and the cost of a trade. Make it
again when the strategy's code or default settings change (its version, version.py); the API judges a model account
only against the band of the version it runs."""

from __future__ import annotations

import argparse
import json
import logging
import math
import os
import random
import sys
import time
from collections.abc import Mapping, Sequence
from datetime import UTC, date, datetime, timedelta
from typing import Any

import httpx
from osprey_strategies import ALL, Bar, StrategyEntry, by_slug

from . import backtest
from .api import iso
from .bars import GRACE_S, STEP
from .coinbase import NotListed, fetch_candles
from .strategy import FEE_RATE
from .version import strategy_version

HORIZON_DAYS = 365
PATHS = 2_000
BLOCK_DAYS = 20
SEED = 7
MIN_DAYS = 60  # fewer backtest days than this can't make a useful band
DEFAULT_DAYS = 3 * 365
DAY = 86_400
log = logging.getLogger(__name__)


def day_closes(values: Sequence[tuple[int, float]]) -> list[tuple[date, float]]:
    """The last value of each UTC day, oldest first."""
    out: dict[date, float] = {}
    for t, v in values:
        out[datetime.fromtimestamp(t, UTC).date()] = v
    return sorted(out.items())


def daily_returns(values: Sequence[tuple[int, float]]) -> list[float]:
    """One return per whole day: from the first value, then from each day's close to the next."""
    closes = [v for _, v in day_closes(values)]
    if not values:
        return []
    prev = values[0][1]
    out = []
    for v in closes:
        out.append(v / prev - 1)
        prev = v
    return out


def bootstrap_indices(n: int, length: int, mean_block: float, rng: random.Random) -> list[int]:
    """One stationary-bootstrap resample of positions in [0, n): each step continues the block (the next position,
    wrapping round) or, with chance 1 / mean_block, starts a new block at a random position."""
    if n < 1 or mean_block < 1:
        raise ValueError("need at least one return and mean_block >= 1")
    restart = 1 / mean_block
    out = [rng.randrange(n)]
    for _ in range(length - 1):
        out.append(rng.randrange(n) if rng.random() < restart else (out[-1] + 1) % n)
    return out


def percentile(sorted_values: Sequence[float], q: float) -> float:
    """Linear interpolation between the closest ranks (numpy's default), on values sorted ascending."""
    k = (len(sorted_values) - 1) * q / 100
    lo = math.floor(k)
    hi = min(lo + 1, len(sorted_values) - 1)
    return sorted_values[lo] + (sorted_values[hi] - sorted_values[lo]) * (k - lo)


def paths_band(returns: Sequence[float], horizon: int = HORIZON_DAYS, paths: int = PATHS,
               mean_block: float = BLOCK_DAYS, seed: int = SEED) -> dict[str, list[float]]:
    """Per day 1..horizon: percentiles of the return since start (p1, p5, p50, p95) and the 95th percentile of the
    worst fall so far, all in percent (a fall is positive)."""
    rng = random.Random(seed)
    totals: list[list[float]] = [[] for _ in range(horizon)]
    falls: list[list[float]] = [[] for _ in range(horizon)]
    for _ in range(paths):
        value, peak, worst = 1.0, 1.0, 0.0
        for d, i in enumerate(bootstrap_indices(len(returns), horizon, mean_block, rng)):
            value *= 1 + returns[i]
            peak = max(peak, value)
            worst = max(worst, 1 - value / peak)
            totals[d].append(value - 1)
            falls[d].append(worst)
    out: dict[str, list[float]] = {"p1": [], "p5": [], "p50": [], "p95": [], "fallP95": []}
    for d in range(horizon):
        t = sorted(totals[d])
        for q in (1, 5, 50, 95):
            out[f"p{q}"].append(round(percentile(t, q) * 100, 4))
        out["fallP95"].append(round(percentile(sorted(falls[d]), 95) * 100, 4))
    return out


def make_band(entry: StrategyEntry, bars: Mapping[str, Sequence[Bar]], start_t: int, end_t: int,
              now: datetime | None = None, paths: int = PATHS, seed: int = SEED) -> dict[str, Any]:
    """Backtests the model account from `start_t` (earlier bars are its warm-up) on bars that closed by `end_t`, and
    returns the band as sent to the API. Raises ValueError when the test is too short."""
    seen = {c: [b for b in bs if b.t + STEP <= end_t] for c, bs in bars.items()}
    result = backtest.run(entry, seen, start_t)
    # A status is posted GRACE_S after its bar ends: count it in the day its bar ended in. The account starts at
    # start_t with its start money; the status posted at the warm-up, before any bar of the test, is that money too.
    shifted = [(t - GRACE_S - 1, v) for t, v in result.values]
    returns = daily_returns([(start_t, backtest.START_USD), *((t, v) for t, v in shifted if t >= start_t)])
    if len(returns) < MIN_DAYS:
        raise ValueError(f"Only {len(returns)} days of backtest; at least {MIN_DAYS} are needed.")
    days = len(returns)
    start_usd = backtest.START_USD
    per30 = 30 / days
    # Buying the first position is not turnover: the trades of the first day are kept apart, so a live account that
    # buys the same start position is not judged against them as if they recurred every month.
    first_day = [n for t, n in result.trade_counts if t - GRACE_S - 1 < start_t + 86_400]
    start_trades = first_day[-1] if first_day else 0
    later = 30 / (days - 1)
    band = paths_band(returns, paths=paths, seed=seed)
    return {
        "slug": entry.spec.slug,
        "version": strategy_version(entry),
        "createdAt": iso(now or datetime.now(UTC)),
        "testFrom": iso(datetime.fromtimestamp(start_t, UTC)),
        "testTo": iso(datetime.fromtimestamp(end_t, UTC)),
        "testDays": days,
        "testReturnPct": round((result.values[-1][1] / start_usd - 1) * 100, 4),
        "feeRate": FEE_RATE,
        "paths": paths,
        "blockDays": BLOCK_DAYS,
        "seed": seed,
        "startTrades": start_trades,
        "tradesPer30d": round((result.trades - start_trades) * later, 4),
        "feesPer30dPct": round(result.fees_usd / start_usd * 100 * per30, 4),
        "costPerTradePct": round((result.fees_usd + result.slippage_usd) / result.traded_usd * 100, 4)
        if result.traded_usd else FEE_RATE * 100,
        **band,
    }


def fetch(client: httpx.Client, coins: Sequence[str], start: int, end: int) -> dict[str, list[Bar]]:
    """Closed 5-minute bars per coin from Coinbase; coins it doesn't list are left out."""
    out: dict[str, list[Bar]] = {}
    for coin in coins:
        try:
            out[coin] = fetch_candles(client, coin, start, end, lambda: time.sleep(0.15))
        except NotListed:
            log.warning("Coinbase does not list %s-USD; it is left out", coin)
        log.info("%s: %d bars", coin, len(out.get(coin, [])))
    return out


def _api() -> tuple[str, dict[str, str]]:
    api_url = os.environ.get("API_URL", "http://localhost:8000/api").rstrip("/")
    token = os.environ.get("ENGINE_TOKEN", "")
    return api_url, {"Authorization": f"Bearer {token}"} if token else {}


def has_band(slug: str, version: str) -> bool:
    """Whether the API already holds this version's band. An API that can't say counts as no."""
    api_url, headers = _api()
    try:
        r = httpx.get(f"{api_url}/internal/bands/{slug}/{version}", headers=headers, timeout=10.0)
        return r.status_code == 200 and bool(r.json().get("exists"))
    except (httpx.HTTPError, ValueError):
        return False


def make_one(entry: StrategyEntry, days: int, end_day: date, out: str | None) -> int:
    end_t = int(datetime(end_day.year, end_day.month, end_day.day, tzinfo=UTC).timestamp())
    start_t = end_t - days * DAY
    warm_t = start_t - (entry.spec.history_hours + 1) * 3600
    log.info("Backtesting %s from %s to %s", entry.spec.slug, end_day - timedelta(days=days), end_day)
    with httpx.Client(timeout=30.0) as client:
        bars = fetch(client, entry.spec.coins, warm_t, end_t)
    band = make_band(entry, bars, start_t, end_t)
    del bars
    log.info("%s version %s: %d days, %.1f%% return, %.1f trades a month, p5/p50/p95 at 60 days %.1f/%.1f/%.1f%%",
             band["slug"], band["version"], band["testDays"], band["testReturnPct"], band["tradesPer30d"],
             band["p5"][59], band["p50"][59], band["p95"][59])
    if out:
        with open(out, "w") as f:
            json.dump(band, f)
        return 0
    api_url, headers = _api()
    r = httpx.post(f"{api_url}/internal/bands/{entry.spec.slug}", json=band, headers=headers, timeout=30.0)
    if r.status_code >= 400:
        log.error("The API refused the band: HTTP %d", r.status_code)
        return 1
    log.info("Band sent to the API")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m osprey_engine.band",
                                     description="Backtest a strategy and make its expected band.")
    parser.add_argument("--strategy", required=True, help="a strategy's slug, or 'all' (every model account)")
    parser.add_argument("--days", type=int, default=DEFAULT_DAYS, help="days of backtest (default 3 years)")
    parser.add_argument("--end", help="YYYY-MM-DD, UTC; candles that closed before it (default: today)")
    parser.add_argument("--out", help="write the band to this file instead of sending it to the API")
    parser.add_argument("--if-missing", action="store_true",
                        help="skip a strategy whose current version already has its band in the API")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    if args.strategy == "all":
        if args.out:
            parser.error("--out takes one strategy.")
        entries = [e for e in ALL if not e.spec.own]
    else:
        entry = by_slug(args.strategy)
        if entry.spec.own:
            parser.error("Your own mix has no model account, so it has no band.")
        entries = [entry]
    end_day = date.fromisoformat(args.end) if args.end else datetime.now(UTC).date()
    failed = 0
    for entry in entries:
        if args.if_missing and not args.out and has_band(entry.spec.slug, strategy_version(entry)):
            log.info("%s: this version already has its band", entry.spec.slug)
            continue
        try:
            failed += make_one(entry, args.days, end_day, args.out)
        except Exception:  # one strategy failing never stops the others
            log.exception("%s: no band", entry.spec.slug)
            failed += 1
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
