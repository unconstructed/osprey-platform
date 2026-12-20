"""A crypto strategy's model account on past 5-minute candles, in a Nautilus `BacktestEngine`.

The same `ModelAccountStrategy` that trades the live model account runs here, on the default settings, with the same
0.3% placeholder fee and the same bar timing (a bar is stamped with its start and closes on the strategy's own
timer). Used to make the expected band for the live vs backtest check (band.py), and by the parity test.

The data goes in a few days at a time and the cache keeps only the newest bars, so memory stays flat over years of
5-minute bars."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any

from nautilus_trader.backtest import BacktestEngine
from nautilus_trader.common import CacheConfig, LoggerConfig, LogLevel
from nautilus_trader.config import BacktestEngineConfig
from nautilus_trader.execution import MakerTakerFeeModel
from nautilus_trader.model import (
    AccountType,
    Currency,
    CurrencyPair,
    Money,
    OmsType,
    Price,
    Quantity,
    Symbol,
    TraderId,
)
from nautilus_trader.model import Bar as NautilusBar
from osprey_strategies import Bar, StrategyEntry

from .bars import GRACE_S, STEP, BarBook
from .strategy import FEE_RATE, USD, VENUE, ModelAccountStrategy, bar_type, instrument_id

NS = 1_000_000_000
START_USD = 10_000.0
CHUNK_BARS = 7 * 24 * 12  # a week of bars per coin handed to the engine at a time
SIZE_DP = 8


@dataclass
class Recorder:
    """Stands in for the API: keeps every status the model account posts, and serves no customers."""

    values: list[tuple[int, float]] = field(default_factory=list)  # (unix seconds, value in USD)
    trades: list[tuple[int, int]] = field(default_factory=list)  # (unix seconds, trades so far)
    last: dict[str, Any] = field(default_factory=dict)

    def add_signals(self, signals: list[dict[str, Any]]) -> None: ...

    def set_status(self, body: dict[str, Any]) -> None:
        self.last = body
        self.values.append((_unix(body["at"]), float(body["valueUsd"])))
        self.trades.append((_unix(body["at"]), int(body.get("trades", 0))))

    def work(self) -> tuple[int, list[dict[str, Any]]]:
        return 0, []

    def add_decisions(self, decisions: list[dict[str, Any]]) -> None: ...


@dataclass(frozen=True)
class Result:
    values: list[tuple[int, float]]  # the model account's value at each bar close, oldest first
    trades: int
    traded_usd: float
    fees_usd: float
    slippage_usd: float
    problems: list[str]
    strategy: ModelAccountStrategy
    trade_counts: list[tuple[int, int]] = field(default_factory=list)  # (unix seconds, trades so far) per status


def _unix(iso: str) -> int:
    from datetime import datetime

    return int(datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp())


def price_dp(bars: Sequence[Bar]) -> int:
    """Decimals that keep at least 5 significant digits at the coin's lowest price: 2 for BTC, more for cheap coins."""
    low = min((b.low for b in bars if b.low > 0), default=1.0)
    dp = 2
    while dp < 10 and low * 10**dp < 10_000:
        dp += 1
    return dp


def run(
    entry: StrategyEntry,
    bars: Mapping[str, Sequence[Bar]],
    start_t: int,
    settings: Mapping[str, Any] | None = None,
    sink: Any = None,
    start_usd: float = START_USD,
) -> Result:
    """Runs the model account over `bars` (per coin, oldest first, 5-minute bars stamped with their start). Bars
    starting before `start_t` go in as history, like the live engine's warm-up; the account starts at `start_t`.
    `sink` (default: a Recorder) receives what the live engine would post."""
    coins = [c for c in entry.spec.coins if bars.get(c)]
    if not coins:
        raise ValueError(f"No candles for any of {entry.spec.slug}'s coins.")
    t0 = start_t - start_t % STEP
    end_t = max(bars[c][-1].t for c in coins) + STEP
    if end_t <= t0:
        raise ValueError("No candles after the start: nothing to test.")
    book = BarBook(coins, keep=(entry.spec.history_hours + 2) * 12, boundary=t0)
    for c in coins:
        book.load(c, [b for b in bars[c] if b.t < t0])

    recorder = sink if sink is not None else Recorder()
    engine = BacktestEngine(
        BacktestEngineConfig(
            trader_id=TraderId("BACKTEST-001"),
            logging=LoggerConfig(stdout_level=LogLevel.ERROR, bypass_logging=True),
            cache=CacheConfig(bar_capacity=2),
        )
    )
    try:
        engine.add_venue(
            VENUE,
            OmsType.NETTING,
            AccountType.CASH,
            [Money(start_usd, USD)],
            fee_model=MakerTakerFeeModel(Decimal(str(FEE_RATE)), Decimal(str(FEE_RATE))),
        )
        dps: dict[str, int] = {}
        for coin in coins:
            dp = dps[coin] = price_dp(bars[coin])
            engine.add_instrument(
                CurrencyPair(
                    instrument_id(coin),
                    Symbol(f"{coin}-USD"),
                    Currency.from_str(coin),
                    USD,
                    dp,
                    SIZE_DP,
                    Price(10**-dp, dp),
                    Quantity.from_str(f"{10**-SIZE_DP:.{SIZE_DP}f}"),
                    0,
                    0,
                )
            )
        strategy = ModelAccountStrategy(entry, book, recorder, settings=settings, start_usd=start_usd)
        engine.add_strategy(strategy)
        live = {c: [b for b in bars[c] if b.t >= t0] for c in coins}
        for lo in range(t0, end_t, CHUNK_BARS * STEP):
            hi = lo + CHUNK_BARS * STEP
            data = [_bar(c, b, dps[c]) for c in coins for b in live[c] if lo <= b.t < hi]
            data.sort(key=lambda x: x.ts_init)
            if data:
                engine.add_data(data)
            if hi < end_t:
                engine.run(start=lo * NS, end=hi * NS, streaming=True)
                engine.clear_data()
        engine.run(start=max(t0, end_t - CHUNK_BARS * STEP) * NS, end=(end_t + GRACE_S + 1) * NS)
    finally:
        engine.dispose()
    values = recorder.values if isinstance(recorder, Recorder) else []
    counts = recorder.trades if isinstance(recorder, Recorder) else []
    return Result(values, strategy.trades, strategy.traded_usd, strategy.fees_usd, strategy.slippage_usd,
                  list(strategy.problems), strategy, counts)


def _bar(coin: str, b: Bar, dp: int) -> NautilusBar:
    # As live: stamped with the bar's start, arriving at its end.
    return NautilusBar(
        bar_type(coin),
        Price(b.open, dp),
        Price(b.high, dp),
        Price(b.low, dp),
        Price(b.close, dp),
        Quantity.from_str(f"1000.{'0' * SIZE_DP}"),  # volume at the size precision, or the venue skips the bar
        b.t * NS,
        (b.t + STEP) * NS,
    )
