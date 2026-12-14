"""Test it first (stocktest.py): the measures on hand-built prices, the span and its limits, and a run from a worker
thread while a bare LiveNode ticks (rc9 can't run a backtest inside a LiveNode callback)."""

from __future__ import annotations

import math
import threading
from collections.abc import Callable
from datetime import date, timedelta
from typing import Any

import pytest
from nautilus_trader.common import LogLevel

from osprey_engine import stocktest
from osprey_engine.stocks import StockHost, build_node
from osprey_engine.stocktest import Day, TestError, prepare, run_test

END = date(2026, 12, 11)
HOSTS: list[Any] = []  # a LiveNode may let go of its strategy on one of its own threads; held here instead


def weekdays(first: date, last: date) -> list[date]:
    out, d = [], first
    while d <= last:
        if d.weekday() < 5:
            out.append(d)
        d += timedelta(days=1)
    return out


def series(days: list[date], close: Callable[[int], float]) -> list[Day]:
    """Bars that open at the close before (no gaps), so the arithmetic below is exact."""
    out, prev = [], close(0)
    for i, d in enumerate(days):
        c = round(close(i), 4)
        out.append(Day(d, prev, max(prev, c), min(prev, c), c))
        prev = c
    return out


ALL_SPY = {"holdings": [{"symbol": "SPY", "pct": 100}], "bandPct": 50}


def fall_path(n: int, warm: int) -> Callable[[int], float]:
    """Flat at 100 through the warm-up, then up to 200, down 30% to 140, and up to 180 at the end."""
    a, b = warm + (n - warm) // 3, warm + 2 * (n - warm) // 3

    def close(i: int) -> float:
        if i <= warm:
            return 100.0
        if i <= a:
            return 100 + 100 * (i - warm) / (a - warm)
        if i <= b:
            return 200 - 60 * (i - a) / (b - a)
        return 140 + 40 * (i - b) / (n - 1 - b)

    return close


def test_measures_on_a_known_fall() -> None:
    days = weekdays(date(2023, 1, 2), END)
    warm = len(days) - len(weekdays(date(2024, 12, 2), END))  # about two years of test after the warm-up
    spy = series(days, fall_path(len(days), warm))
    result = run_test(ALL_SPY, {"SPY": spy}, END)
    plan = prepare(ALL_SPY, {"SPY": spy}, END)
    assert result["from"] == plan.sessions[0].isoformat() and result["to"] == END.isoformat()
    first = plan.sessions[0]
    assert len(plan.warm_up) >= stocktest.WARM_UP and first >= days[stocktest.WARM_UP]

    # The mix: one buy at the second session's open (1 bp in for SPY, a cent kept back), then held.
    open1, last = plan.opens["SPY"][1], spy[-1].close
    qty = math.floor((10_000 * (9_999.99 / 10_001)) / open1 * 1e9) / 1e9
    cash = 10_000 - qty * open1 - round(qty * open1 * 0.0001, 2)
    end = cash + qty * last
    years = (END - first).days / 365.25
    mix = result["mix"]
    assert mix["endUsd"] == pytest.approx(end, abs=0.01)
    assert mix["yearlyPct"] == pytest.approx(((end / 10_000) ** (1 / years) - 1) * 100, abs=0.01)
    peak = next(b.day for b in spy if b.close == 200.0)
    low = next(b.day for b in spy if b.close == 140.0)
    assert mix["worstDropPct"] == pytest.approx(30.0, abs=0.01)
    assert (mix["worstDropFrom"], mix["worstDropTo"]) == (peak.isoformat(), low.isoformat())
    assert result["trades"] == 1

    # The S&P 500 line: bought at the same open with 1 bp in, then held; the mix matches it within 1 bp.
    sp500 = result["sp500"]
    assert sp500["endUsd"] == pytest.approx(10_000 * 0.9999 / open1 * last, abs=0.01)
    assert abs(mix["endUsd"] / sp500["endUsd"] - 1) < 0.0001
    assert sp500["worstDropPct"] == pytest.approx(30.0, abs=0.01)

    # Weekly points, starting at 10,000 for both.
    points = result["points"]
    assert points[0] == {"at": first.isoformat(), "mix": 10_000.0, "sp500": 10_000.0}
    assert points[-1]["at"] == END.isoformat() and points[-1]["mix"] == mix["endUsd"]
    at = [date.fromisoformat(p["at"]) for p in points]
    gaps = [(b - a).days for a, b in zip(at, at[1:], strict=False)]
    assert max(gaps) <= 7 and len(points) == pytest.approx(years * 52.2, abs=3)
    assert result["shortHistory"] == [{"symbol": "SPY", "since": "2023-01-02"}]  # under 10 years with its warm-up
    assert result["startUsd"] == 10_000.0 and result["costBps"] == 5.0
    assert result["years"] == round(years, 2)


def ten_years() -> dict[str, list[Day]]:
    days = weekdays(date(2015, 6, 1), END)
    return {
        "SPY": series(days, lambda i: 200 + i * 0.05),
        "BND": series(days, lambda i: 80 + math.sin(i / 50)),
        "BIL": series(days, lambda i: 90 + i * 0.001),
    }


MIX = {"holdings": [{"symbol": "SPY", "pct": 40}, {"symbol": "VXUS", "pct": 20}, {"symbol": "BND", "pct": 40}],
       "protectPct": 50}


def test_ten_years_when_every_holding_has_them() -> None:
    bars = {**ten_years(), "VXUS": series(weekdays(date(2015, 6, 1), END), lambda i: 50 + i * 0.01)}
    result = run_test(MIX, bars, END)
    assert result["from"] == "2016-12-12" and result["years"] == 10.0 and result["shortHistory"] == []
    assert len(result["points"]) <= 2000 and result["trades"] > 100


def test_a_young_holding_shortens_the_test_and_is_listed() -> None:
    young = weekdays(date(2023, 3, 6), END)
    bars = {**ten_years(), "VXUS": series(young, lambda i: 50 + i * 0.01)}
    result = run_test(MIX, bars, END)
    assert result["from"] == "2023-03-06"
    assert result["shortHistory"] == [{"symbol": "VXUS", "since": "2023-03-06"}]
    assert result["years"] == pytest.approx(3.77, abs=0.01)


def test_under_a_year_after_the_warm_up_is_refused_with_the_reason() -> None:
    young = weekdays(date(2026, 4, 6), END)
    bars = {**ten_years(), "VXUS": series(young, lambda i: 50.0)}
    with pytest.raises(TestError, match=r"^Not enough history: VXUS has only 8 months of prices here\.$"):
        run_test(MIX, bars, END)
    with pytest.raises(TestError, match=r"^Not enough history: VXUS has no prices here\.$"):
        run_test(MIX, ten_years(), END)
    # The S&P 500 needs its warm-up (the 200-day average) before the year.
    short_spy = {**ten_years(), "VXUS": series(weekdays(date(2015, 6, 1), END), lambda i: 50.0)}
    short_spy["SPY"] = [b for b in short_spy["SPY"] if b.day >= date(2025, 6, 2)]
    with pytest.raises(TestError, match="SPY has only 18 months"):
        run_test(MIX, short_spy, END)


def test_missing_sessions_repeat_the_close_before_and_bad_bars_are_dropped() -> None:
    days = weekdays(date(2015, 6, 1), END)
    raw: dict[str, list[list[Any]]] = {
        "SPY": [[d.isoformat(), 100, 101, 99, 100 + i * 0.01] for i, d in enumerate(days)],
        "BND": [[d.isoformat(), 80, 80, 80, 80.123456] for i, d in enumerate(days) if i % 10],  # gaps
    }
    raw["BND"][5][4] = float("nan")  # a broken close
    bars = stocktest.parse_bars(raw)
    assert bars["BND"][0].close == 80.1235  # rounded to 4 places
    plan = prepare({"holdings": [{"symbol": "BND", "pct": 50}]}, bars, END)
    assert len(plan.closes["BND"]) == len(plan.sessions) and set(plan.closes["BND"]) == {80.1235}


def test_runs_in_a_worker_thread_while_a_live_node_ticks() -> None:
    class Idle:
        def work(self) -> tuple[int, list[dict[str, Any]]]:
            return 0, []

        def add_decisions(self, decisions: list[dict[str, Any]]) -> None: ...

        def closes(self, as_of: str) -> list[float] | None:
            return None

    host = StockHost(Idle(), Idle(), tick_s=0.2)
    HOSTS.append(host)
    node = build_node(host, level=LogLevel.ERROR, quick_stop=True)
    handle = node.handle()
    got: dict[str, Any] = {}

    def worker() -> None:
        try:
            for _ in range(100):
                if host.ticks >= 2:
                    break
                threading.Event().wait(0.1)
            got["before"] = host.ticks
            got["result"] = run_test(ALL_SPY, ten_years(), END)
            threading.Event().wait(0.5)
            got["after"] = host.ticks
        except Exception as exc:
            got["error"] = exc
        finally:
            handle.stop()

    thread = threading.Thread(target=worker, daemon=True)
    thread.start()
    guard = threading.Timer(60, handle.stop)  # never hang the suite
    guard.start()
    try:
        node.run()
    finally:
        guard.cancel()
        thread.join(30)
        node.dispose()
    assert "error" not in got, got.get("error")
    assert got["result"]["years"] == 10.0
    assert got["before"] >= 2 and got["after"] > got["before"]  # the node kept ticking through the test
