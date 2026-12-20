"""The expected band for the live vs backtest check (band.py), the backtest it is made from (backtest.py), and the
model account's trade figures the live check compares with it."""

from __future__ import annotations

import random
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any

import pytest
from osprey_strategies import Bar, by_slug
from test_parity import WARM_UP, load_fixture, run_backtest

from osprey_engine import backtest, band
from osprey_engine.api import status_body
from osprey_engine.strategy import FEE_RATE
from osprey_engine.version import strategy_version

DAY = 86_400
T0 = 1_767_225_600  # 2026-01-01 00:00 UTC
NOW = datetime(2026, 12, 20, tzinfo=UTC)


def flat_bars(coins: list[str], start: int, end: int, price: float = 100.0) -> dict[str, list[Bar]]:
    return {c: [Bar(t, price, price, price, price) for t in range(start, end, 300)] for c in coins}


def walk_bars(coins: tuple[str, ...], start: int, end: int, seed: int = 1) -> dict[str, list[Bar]]:
    rng = random.Random(seed)
    out: dict[str, list[Bar]] = {}
    for c in coins:
        p, bars = 100.0, []
        for t in range(start, end, 300):
            o = p
            p *= 1 + rng.gauss(0, 0.003)
            bars.append(Bar(t, o, max(o, p) * 1.001, min(o, p) * 0.999, p))
        out[c] = bars
    return out


# --- the pure parts, by hand ---------------------------------------------------------------------------------------

def test_percentile_interpolates_like_numpy() -> None:
    assert band.percentile([1, 2, 3, 4], 50) == 2.5
    assert band.percentile([1, 2, 3, 4], 95) == pytest.approx(3.85)
    assert band.percentile([1, 2, 3, 4], 0) == 1 and band.percentile([1, 2, 3, 4], 100) == 4
    assert band.percentile([7.0], 5) == 7.0


def test_daily_returns_take_each_utc_day_s_last_value() -> None:
    values = [(T0, 100.0), (T0 + 3600, 105.0), (T0 + DAY - 1, 110.0), (T0 + DAY + 60, 99.0), (T0 + 2 * DAY + 5, 121.0)]
    assert band.daily_returns(values) == pytest.approx([0.10, 99 / 110 - 1, 121 / 99 - 1])
    assert band.daily_returns([]) == []


def test_bootstrap_continues_blocks_and_restarts_about_once_a_block() -> None:
    rng = random.Random(3)
    idx = band.bootstrap_indices(50, 20_000, 20, rng)
    assert all(0 <= i < 50 for i in idx)
    restarts = sum(1 for a, b in zip(idx, idx[1:], strict=False) if b != (a + 1) % 50)
    assert 0.04 < restarts / len(idx) < 0.06  # 1 / 20, less the restarts that land on the next position anyway
    same = band.bootstrap_indices(50, 100, 20, random.Random(9))
    assert same == band.bootstrap_indices(50, 100, 20, random.Random(9))
    with pytest.raises(ValueError):
        band.bootstrap_indices(0, 10, 20, rng)
    with pytest.raises(ValueError):
        band.bootstrap_indices(5, 10, 0.5, rng)


def test_a_constant_return_gives_a_band_with_no_width() -> None:
    b = band.paths_band([0.01] * 30, horizon=10, paths=50)
    for d in range(10):
        expected = round((1.01 ** (d + 1) - 1) * 100, 4)
        assert b["p1"][d] == b["p5"][d] == b["p50"][d] == b["p95"][d] == pytest.approx(expected, abs=1e-4)
        assert b["fallP95"][d] == 0
    down = band.paths_band([-0.02] * 30, horizon=5, paths=20)
    assert down["fallP95"] == pytest.approx([round((1 - 0.98 ** (d + 1)) * 100, 4) for d in range(5)], abs=1e-4)


def test_the_band_widens_with_time_and_keeps_its_order() -> None:
    rng = random.Random(4)
    b = band.paths_band([rng.gauss(0.0005, 0.03) for _ in range(400)], horizon=365, paths=400)
    for d in range(365):
        assert b["p1"][d] <= b["p5"][d] <= b["p50"][d] <= b["p95"][d]
    assert b["p95"][364] - b["p5"][364] > 3 * (b["p95"][13] - b["p5"][13])
    assert b["fallP95"] == sorted(b["fallP95"])  # the worst fall so far never shrinks


# --- the backtest and the band ---------------------------------------------------------------------------------------

def test_the_chunked_backtest_decides_and_values_like_one_run() -> None:
    bars = load_fixture()
    for slug, settings in [("dip-buy-btc", {"dropPct": 2, "takeProfitPct": 2, "stopLossPct": 2, "lookbackHours": 6}),
                           ("momentum-bold", {"lookbackHours": 24, "rotateHours": 6})]:
        one, (cash, held, prices) = run_backtest(slug, bars, settings)
        result = backtest.run(by_slug(slug), bars, bars["BTC"][WARM_UP].t, settings)
        assert list(result.strategy.decisions) == list(one.decisions)
        assert result.values[-1][1] == pytest.approx(cash + sum(q * prices[c] for c, q in held.items()), abs=0.01)
        assert result.problems == []


def test_the_backtest_counts_trades_fees_and_costs() -> None:
    bars = load_fixture()
    result = backtest.run(by_slug("momentum-bold"), bars, bars["BTC"][WARM_UP].t, {"lookbackHours": 24,
                                                                                    "rotateHours": 6})
    assert result.trades >= 4
    assert result.fees_usd == pytest.approx(result.traded_usd * FEE_RATE, rel=1e-3)
    assert result.slippage_usd == pytest.approx(0, abs=0.01)  # fills at the bar's price: the price it was sized at
    stats = result.strategy.fill_stats()
    assert stats["trades"] == result.trades and stats["version"] == strategy_version(by_slug("momentum-bold"))


def test_flat_prices_give_the_known_answer() -> None:
    """Steady mix on flat prices: one first buy, so the only change is its 0.3% fee."""
    entry = by_slug("steady-mix")
    days = 90
    bars = flat_bars(list(entry.spec.coins), T0 - 2 * DAY, T0 + days * DAY)
    b = band.make_band(entry, bars, T0, T0 + days * DAY, now=NOW, paths=200)
    assert b["testDays"] == days
    assert b["costPerTradePct"] == pytest.approx(FEE_RATE * 100, abs=1e-3)
    bought = -b["testReturnPct"] / (FEE_RATE * 100)  # the share of the money bought
    assert 0.3 < bought < 0.7  # Steady holds 20-60% in coins
    # BTC and ETH, bought once each on the first day: the start position, kept apart from the monthly turnover.
    assert b["startTrades"] == 2 and b["tradesPer30d"] == 0.0
    assert b["p50"][0] in (0.0, pytest.approx(b["testReturnPct"]))  # day 1 is the fee day or a flat day
    assert b["p50"][-1] <= 0 and b["p95"][-1] <= 0  # nothing but fees: no path ends up
    assert b["slug"] == "steady-mix" and b["version"] == strategy_version(entry)
    assert len(b["p5"]) == len(b["fallP95"]) == band.HORIZON_DAYS


def test_no_future_data_and_the_same_seed_gives_the_same_band() -> None:
    entry = by_slug("steady-mix")
    end = T0 + 70 * DAY
    bars = walk_bars(entry.spec.coins, T0 - 2 * DAY, end + 20 * DAY)
    b1 = band.make_band(entry, bars, T0, end, now=NOW, paths=200)
    later = {c: [b if b.t + 300 <= end else Bar(b.t, b.open * 3, b.high * 3, b.low * 3, b.close * 3) for b in bs]
             for c, bs in bars.items()}
    assert band.make_band(entry, later, T0, end, now=NOW, paths=200) == b1  # candles after the end change nothing
    assert band.make_band(entry, bars, T0, end, now=NOW, paths=200, seed=8) != b1
    changed = {c: [Bar(b.t, b.open, b.high * 1.01, b.low, b.close * 1.01) if b.t == end - 300 else b for b in bs]
               for c, bs in bars.items()}
    assert band.make_band(entry, changed, T0, end, now=NOW, paths=200) != b1  # the last bar before the end counts


def test_a_short_backtest_is_refused() -> None:
    entry = by_slug("steady-mix")
    bars = flat_bars(list(entry.spec.coins), T0 - DAY, T0 + 30 * DAY)
    with pytest.raises(ValueError, match="at least 60"):
        band.make_band(entry, bars, T0, T0 + 30 * DAY, now=NOW)


def test_the_command_writes_the_band(tmp_path: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    entry = by_slug("dip-buy-btc")
    end = T0 + 65 * DAY
    bars = walk_bars(entry.spec.coins, T0 - 4 * DAY, end)
    monkeypatch.setattr(band, "fetch", lambda _client, coins, start, stop: {c: bars[c] for c in coins})
    monkeypatch.setattr(band, "PATHS", 100)
    out = tmp_path / "band.json"
    assert band.main(["--strategy", "dip-buy-btc", "--days", "65", "--end", "2026-03-07", "--out", str(out)]) == 0
    import json

    written = json.loads(out.read_text())
    assert written["testDays"] == 65 and written["version"] == strategy_version(entry)
    with pytest.raises(SystemExit):
        band.main(["--strategy", "own-mix", "--out", str(out)])


def test_all_makes_every_missing_band_and_one_failure_never_stops_the_others(monkeypatch: pytest.MonkeyPatch) -> None:
    made: list[str] = []
    monkeypatch.setattr(band, "has_band", lambda slug, version: slug == "steady-mix")

    def make_one(entry: Any, days: int, end_day: Any, out: Any) -> int:
        made.append(entry.spec.slug)
        if entry.spec.slug == "dip-buy-btc":
            raise RuntimeError("Coinbase down")
        return 0

    monkeypatch.setattr(band, "make_one", make_one)
    assert band.main(["--strategy", "all", "--if-missing", "--days", "90"]) == 1  # one failed
    assert made == ["cash-first-mix", "dip-buy-btc", "momentum-bold", "momentum-explorer"]  # never own-mix
    made.clear()
    assert band.main(["--strategy", "all", "--days", "90"]) == 1
    assert "steady-mix" in made  # without --if-missing every one is made again


def test_has_band_counts_an_unreachable_api_as_no(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("API_URL", "http://127.0.0.1:9/api")
    assert band.has_band("steady-mix", "abc") is False


# --- the strategy version and the live status ------------------------------------------------------------------------

def test_the_version_follows_the_code_and_the_defaults() -> None:
    entry = by_slug("dip-buy-btc")
    assert strategy_version(entry) == strategy_version(by_slug("dip-buy-btc"))
    assert len(strategy_version(entry)) == 12
    assert strategy_version(entry) != strategy_version(by_slug("steady-mix"))
    spec = entry.spec
    moved = replace(spec, settings=(replace(spec.settings[0], default=spec.settings[0].default + 1),
                                    *spec.settings[1:]))
    assert strategy_version(entry._replace(spec=moved)) != strategy_version(entry)


def test_the_status_carries_the_trade_figures() -> None:
    fills = {"version": "abc", "trades": 3, "tradedUsd": 1200.0, "feesUsd": 3.6, "slippageUsd": 0.4}
    body = status_body(NOW, 10_000, 10_000, 0, {}, NOW, fills)
    assert {k: body[k] for k in fills} == fills
    assert "trades" not in status_body(NOW, 10_000, 10_000, 0, {}, NOW)


def test_a_fill_away_from_the_price_at_the_decision_counts_as_cost() -> None:
    from types import SimpleNamespace

    from nautilus_trader.model import Currency, Money, OrderSide, Price, Quantity

    from osprey_engine.bars import BarBook
    from osprey_engine.strategy import ModelAccountStrategy

    s = ModelAccountStrategy(by_slug("steady-mix"), BarBook(["BTC"], keep=10, boundary=0))
    s.order_refs = {"buy-1": (OrderSide.BUY, 100.0), "sell-1": (OrderSide.SELL, 100.0)}

    def fill(oid: str, qty: str, px: str, fee: Money) -> Any:
        return SimpleNamespace(client_order_id=oid, last_qty=Quantity.from_str(qty), last_px=Price.from_str(px),
                               commission=fee)

    s._count_fill(fill("buy-1", "2", "101.00", Money(0.6, Currency.from_str("USD"))))
    s._count_fill(fill("buy-1", "1", "102.00", Money(0.3, Currency.from_str("USD"))))  # a part fill: one trade
    s._count_fill(fill("sell-1", "1", "99.50", Money(0.001, Currency.from_str("BTC"))))  # fee in the coin
    s._count_fill(fill("unknown", "1", "1.00", Money(1, Currency.from_str("USD"))))  # not ours: ignored
    assert s.trades == 2
    assert s.traded_usd == pytest.approx(202 + 102 + 99.5)
    assert s.fees_usd == pytest.approx(0.9 + 0.001 * 99.5)
    assert s.slippage_usd == pytest.approx(2 * 1 + 1 * 2 + 0.5)  # bought above, sold below the decision price
