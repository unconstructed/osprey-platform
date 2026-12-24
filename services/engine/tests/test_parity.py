"""Parity: the engine's Strategy class on a Nautilus BacktestEngine decides exactly as decide() called directly."""

from __future__ import annotations

import csv
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from nautilus_trader.backtest import BacktestEngine
from nautilus_trader.common import LoggerConfig, LogLevel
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
from nautilus_trader.model import (
    Bar as NautilusBar,
)
from osprey_strategies import Bar, by_slug

from osprey_engine.bars import GRACE_S, STEP, BarBook
from osprey_engine.strategy import FEE_RATE, USD, VENUE, ModelAccountStrategy, bar_type, instrument_id

FIXTURE = Path(__file__).parent / "fixtures" / "bars-2026-11-26.csv"  # real Coinbase candles, BTC/ETH/SOL, 3 days
WARM_UP = 24 * 12  # the first day goes in as warm-up history, the rest through Nautilus
NS = 1_000_000_000


def load_fixture() -> dict[str, list[Bar]]:
    bars: dict[str, list[Bar]] = {}
    with FIXTURE.open() as f:
        for row in csv.DictReader(f):
            bar = Bar(int(row["t"]), float(row["open"]), float(row["high"]), float(row["low"]), float(row["close"]))
            bars.setdefault(row["coin"], []).append(bar)
    return bars


def reference(slug: str, bars: dict[str, list[Bar]], settings: dict[str, Any]) -> list[tuple[int, dict, str]]:
    """decide() called directly at each bar close, from the end of the warm-up on."""
    decide = by_slug(slug).decide
    coins = [c for c in by_slug(slug).spec.coins if c in bars]
    state: dict[str, Any] = {}
    out = []
    n = len(bars["BTC"])
    for i in range(WARM_UP, n + 1):
        history = {c: bars[c][:i] for c in coins}
        now = datetime.fromtimestamp(bars["BTC"][i - 1].t + STEP, UTC)
        decision = decide(history, settings, state, now)
        if decision is not None:
            out.append((int(now.timestamp()), dict(decision.targets), decision.reason))
    return out


Holdings = tuple[float, dict[str, float], dict[str, float]]  # cash, coins held, last prices


def run_backtest(
    slug: str, bars: dict[str, list[Bar]], settings: dict[str, Any], sink: Any = None
) -> tuple[ModelAccountStrategy, Holdings]:
    entry = by_slug(slug)
    coins = [c for c in entry.spec.coins if c in bars]  # the fixture has BTC, ETH and SOL only
    t0 = bars["BTC"][WARM_UP].t
    book = BarBook(coins, keep=10_000, boundary=t0)
    for c in coins:
        book.load(c, bars[c][:WARM_UP])

    engine = BacktestEngine(
        BacktestEngineConfig(
            trader_id=TraderId("OSPREY-001"),
            logging=LoggerConfig(stdout_level=LogLevel.ERROR, bypass_logging=True),
        )
    )
    engine.add_venue(
        VENUE,
        OmsType.NETTING,
        AccountType.CASH,
        [Money(10_000, USD)],
        fee_model=MakerTakerFeeModel(Decimal(str(FEE_RATE)), Decimal(str(FEE_RATE))),
    )
    data = []
    for coin in coins:
        engine.add_instrument(
            CurrencyPair(
                instrument_id(coin),
                Symbol(f"{coin}-USD"),
                Currency.from_str(coin),
                USD,
                2,
                8,
                Price.from_str("0.01"),
                Quantity.from_str("0.00000001"),
                0,
                0,
            )
        )
        for b in bars[coin][WARM_UP:]:
            # As live: stamped with the bar's start, arriving at its end.
            data.append(
                NautilusBar(
                    bar_type(coin),
                    Price(b.open, 2),
                    Price(b.high, 2),
                    Price(b.low, 2),
                    Price(b.close, 2),
                    Quantity.from_str("1000.00000000"),  # volume at the size precision, or the venue skips the bar
                    b.t * NS,
                    (b.t + STEP) * NS,
                )
            )
    strategy = ModelAccountStrategy(entry, book, sink, settings=settings)
    try:
        engine.add_data(data)
        engine.add_strategy(strategy)
        engine.run(start=t0 * NS, end=(bars["BTC"][-1].t + STEP + GRACE_S + 1) * NS)
        holdings = strategy._holdings()
    finally:
        engine.dispose()
    return strategy, holdings


CASES = [
    ("cash-first-mix", {}),
    ("steady-mix", {}),
    ("dip-buy-btc", {}),
    ("dip-buy-btc", {"dropPct": 2, "takeProfitPct": 2, "stopLossPct": 2, "lookbackHours": 6}),
    ("dip-buy-btc", {"dropPct": 2, "takeProfitPct": 2, "lookbackHours": 6, "buyCount": 5, "nextDropPct": 1}),
    ("dip-buy-btc", {"dropPct": 4, "stopLossPct": 7, "lookbackHours": 12}),  # typed values; stop-loss on
    ("momentum-bold", {"lookbackHours": 24, "rotateHours": 6}),
    ("momentum-explorer", {"lookbackHours": 24, "rotateHours": 6}),
]


@pytest.mark.parametrize(("slug", "settings"), CASES)
def test_backtest_decides_like_decide(slug: str, settings: dict[str, Any]) -> None:
    bars = load_fixture()
    expected = reference(slug, bars, settings)
    strategy, _ = run_backtest(slug, bars, settings)
    assert expected, "the fixture should make this strategy decide at least once"
    assert list(strategy.decisions) == expected
    assert list(strategy.problems) == []


def test_model_account_follows_the_targets() -> None:
    bars = load_fixture()
    strategy, (cash, held, prices) = run_backtest("steady-mix", bars, {})
    value = cash + sum(q * prices[c] for c, q in held.items())
    assert 9_000 < value < 11_000  # pretend 10,000 USD, a few days of BTC/ETH moves and 0.3% fees
    for coin, share in strategy.targets.items():
        weight = held.get(coin, 0.0) * prices[coin] / value
        assert abs(weight - share) < 0.05  # steady-mix lets coins drift inside a band before it rebalances


class CustomerApi:
    """Stands in for the API and the outbox: one customer's subscription on their own settings. It keeps the state
    of each decision and hands out a new work list, as the API does."""

    def __init__(self, settings: dict[str, Any]) -> None:
        self.job: dict[str, Any] = {"id": "sub-1", "settings": settings, "state": {}, "rev": "0"}
        self.seq = 1
        self.decided: list[tuple[dict[str, float], str]] = []

    def add_signals(self, signals: list[dict[str, Any]]) -> None: ...
    def set_status(self, body: dict[str, Any]) -> None: ...

    def work(self) -> tuple[int, list[dict[str, Any]]]:
        return self.seq, [dict(self.job)]

    def add_decisions(self, decisions: list[dict[str, Any]]) -> None:
        for d in decisions:
            assert d["subscriptionId"] == "sub-1" and d["rev"] == self.job["rev"]  # never from an older state
            self.job["state"] = d["state"]
            self.job["rev"] = str(int(self.job["rev"]) + 1)
            if d["targets"] is not None:
                self.decided.append((d["targets"], d["reason"]))
        self.seq += 1


CUSTOMERS = [
    ("steady-mix", {"cryptoSharePct": 37, "btcSplitPct": 55, "bandPct": 5}),
    ("dip-buy-btc", {"dropPct": 2, "takeProfitPct": 2, "stopLossPct": 2, "lookbackHours": 6}),
    ("dip-buy-btc", {"dropPct": 2, "takeProfitPct": 2, "lookbackHours": 6, "buyCount": 5, "nextDropPct": 1}),
    ("momentum-bold", {"topK": 2, "lookbackHours": 24, "rotateHours": 6}),
    ("own-mix", {"btcPct": 30, "ethPct": 20, "solPct": 20, "bandPct": 5}),  # no model account: customers only
]


@pytest.mark.parametrize(("slug", "settings"), CUSTOMERS)
def test_nautilus_decides_for_a_customer_on_their_own_settings_like_decide(slug: str, settings: dict[str, Any]) -> None:
    bars = load_fixture()
    expected = [(targets, reason) for _, targets, reason in reference(slug, bars, settings)]
    api = CustomerApi(settings)
    strategy, (cash, held, _) = run_backtest(slug, bars, {}, api)  # the model account stays on the defaults
    assert expected, "the fixture should make these settings decide at least once"
    assert slug.endswith("mix") or len(expected) > 1  # the dip buyer and momentum decide again on later bars
    assert api.decided == expected
    assert list(strategy.problems) == []
    if slug == "own-mix":
        assert (cash, held, list(strategy.decisions)) == (10_000.0, {}, [])  # nothing traded for a model account
