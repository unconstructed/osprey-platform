"""Bars, warm-up, signal building, order planning, and the API outbox (httpx MockTransport, injected clock)."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from osprey_strategies import Bar

from osprey_engine.api import Outbox, build_signals, status_body
from osprey_engine.bars import BarBook, closed_boundary
from osprey_engine.coinbase import fetch_history
from osprey_engine.strategy import plan_orders

T0 = 1_795_651_200  # 2026-11-26T00:00Z, a bar boundary
NOW = datetime(2026, 11, 30, 12, 0, tzinfo=UTC)


def bar(t: int, close: float) -> Bar:
    return Bar(t, close, close + 1, close - 1, close)


# ------------------------------------------------------------------------------------------- bars


def test_closed_boundary_waits_for_the_grace_period() -> None:
    assert closed_boundary(T0 + 300 + 9) == T0  # the bar [T0, T0+300) isn't final yet
    assert closed_boundary(T0 + 300 + 10) == T0 + 300


def test_book_closes_forming_bars_and_fills_gaps_flat() -> None:
    book = BarBook(["BTC", "ETH"], keep=100, boundary=T0 + 600)
    book.load("BTC", [bar(T0, 100.0), bar(T0 + 300, 101.0), bar(T0 + 600, 999.0)])  # the last is still forming
    book.load("ETH", [bar(T0, 10.0)])  # no trades in its second bar
    assert [b.t for b in book.closed["BTC"]] == [T0, T0 + 300]
    assert list(book.closed["ETH"])[-1] == Bar(T0 + 300, 10.0, 10.0, 10.0, 10.0)

    book.update("BTC", bar(T0, 5.0))  # late update for a closed bar: ignored
    book.update("BTC", bar(T0 + 600, 102.0))
    book.update("BTC", bar(T0 + 600, 103.0))  # newer state of the same candle wins
    assert book.last_price("BTC") == 103.0
    assert book.close(T0 + 900)
    assert not book.close(T0 + 900)  # nothing new
    assert list(book.closed["BTC"])[-1].close == 103.0
    assert list(book.closed["ETH"])[-1] == Bar(T0 + 600, 10.0, 10.0, 10.0, 10.0)
    assert book.last_start() == T0 + 600
    assert {c: len(h) for c, h in book.history().items()} == {"BTC": 3, "ETH": 3}


def test_book_keeps_only_the_newest_bars() -> None:
    book = BarBook(["BTC"], keep=3, boundary=T0)
    book.load("BTC", [bar(T0 - 300 * i, 1.0) for i in range(1, 6)])
    assert book.close(T0 + 300 * 1000)  # a long outage
    assert [b.t for b in book.closed["BTC"]] == [T0 + 300 * 997, T0 + 300 * 998, T0 + 300 * 999]


def test_warm_up_pages_candles_and_drops_unlisted_coins() -> None:
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        if "AERO" in request.url.path:
            return httpx.Response(404, json={"message": "NotFound"})
        start = int(datetime.fromisoformat(request.url.params["start"]).timestamp())
        end = int(datetime.fromisoformat(request.url.params["end"]).timestamp())
        rows = [[t, 1.0, 3.0, 2.0, 2.5, 10.0] for t in range(end, start - 1, -300)]  # newest first
        return httpx.Response(200, json=rows)

    client = httpx.Client(transport=httpx.MockTransport(handler))
    boundary = T0 + 30 * 3600
    history, missing = fetch_history(client, ["BTC", "AERO"], 24, boundary, pause=lambda: None)
    assert missing == ["AERO"]
    bars = history["BTC"]
    assert len(bars) == 25 * 12 and bars[0].t == boundary - 25 * 3600 and bars[-1].t == boundary - 300
    assert bars[0] == Bar(bars[0].t, 2.0, 3.0, 1.0, 2.5)
    assert calls.count("/products/BTC-USD/candles") == 1 and calls.count("/products/AERO-USD/candles") == 1


# ------------------------------------------------------------------------------------------- signals and orders


def test_build_signals_only_for_changed_targets() -> None:
    old = {"BTC": 0.0, "ETH": 0.2}
    new = {"BTC": 0.24, "ETH": 0.2, "SOL": 0.0}
    signals = build_signals("steady-mix", old, new, "Starting position", {"BTC": 60_000.0, "ETH": 1_650.0}, NOW)
    assert len(signals) == 1
    s = signals[0]
    assert s["coin"] == "BTC" and s["direction"] == "buy" and s["targetShare"] == 0.24
    assert s["strategy"] == "steady-mix" and s["reason"] == "Starting position" and s["priceAtDecision"] == 60_000.0
    assert s["createdAt"] == "2026-11-30T12:00:00Z" and s["expiresAt"] == "2026-11-30T12:15:00Z"
    sell = build_signals("steady-mix", new, {"BTC": 0.1}, "Drifted", {"BTC": 1.0}, NOW)
    assert sell[0]["direction"] == "sell" and sell[0]["id"] != s["id"]


def test_status_body_matches_the_spec() -> None:
    body = status_body(NOW - timedelta(days=1), 10_000, 10_123.456, 1.234, {"BTC": 0.5}, NOW)
    assert body == {
        "startedAt": "2026-11-29T12:00:00Z",
        "startUsd": 10_000,
        "valueUsd": 10_123.46,
        "maxDrawdownPct": 1.23,
        "targets": {"BTC": 0.5},
        "at": "2026-11-30T12:00:00Z",
    }


def test_plan_orders_sells_and_buys_toward_targets() -> None:
    prices = {"BTC": 100.0, "ETH": 10.0, "SOL": 1.0}
    held = {"BTC": 50.0, "ETH": 100.0}  # 5,000 + 1,000, plus 4,000 cash = 10,000
    sells, buys = plan_orders({"BTC": 0.2, "ETH": 0.0, "SOL": 0.30005}, held, 4_000.0, prices)
    assert sells == {"BTC": 30.0, "ETH": 100.0}  # down to 2,000 USD of BTC; all ETH
    assert buys == {"SOL": 3_000.5}
    sells, buys = plan_orders({"BTC": 0.50005}, {"BTC": 50.0}, 5_000.0, prices)
    assert sells == {} and buys == {}  # a 0.50 USD leg is under the 1 USD minimum


# ------------------------------------------------------------------------------------------- the outbox


class FakeApi:
    def __init__(self) -> None:
        self.up = True
        self.code = 200
        self.requests: list[tuple[str, dict[str, Any], str]] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if not self.up:
            raise httpx.ConnectError("down", request=request)
        self.requests.append((request.url.path, json.loads(request.content), request.headers["Authorization"]))
        return httpx.Response(self.code, json={"accepted": 1, "duplicates": 0})


class Clock:
    def __init__(self) -> None:
        self.t = NOW

    def __call__(self) -> datetime:
        return self.t


def outbox() -> tuple[Outbox, FakeApi, Clock]:
    api, clock = FakeApi(), Clock()
    client = httpx.Client(transport=httpx.MockTransport(api))
    box = Outbox("http://api.test/api/", "secret-token", "steady-mix", client, clock)
    return box, api, clock


def signal(created: datetime, coin: str = "BTC") -> dict[str, Any]:
    return build_signals("steady-mix", {}, {coin: 0.5}, "Test", {coin: 1.0}, created)[0]


def test_outbox_posts_signals_and_status_with_the_token() -> None:
    box, api, _ = outbox()
    box.add_signals([signal(NOW)])
    box.set_status({"valueUsd": 1})
    box.set_status({"valueUsd": 2})  # only the newest status is sent
    assert box.flush()
    assert [(p, a) for p, _, a in api.requests] == [
        ("/api/internal/signals", "Bearer secret-token"),
        ("/api/internal/model-accounts/steady-mix", "Bearer secret-token"),
    ]
    assert api.requests[0][1]["signals"][0]["coin"] == "BTC"
    assert api.requests[1][1] == {"valueUsd": 2}
    assert box.pending() == 0


def test_outbox_retries_with_backoff_while_the_api_is_down() -> None:
    box, api, clock = outbox()
    api.up = False
    box.add_signals([signal(NOW)])
    assert not box.flush()  # failure 1: next try in 2 s
    clock.t += timedelta(seconds=1)
    assert not box.flush() and box.failures == 1  # not due yet: no attempt
    clock.t += timedelta(seconds=1)
    assert not box.flush() and box.failures == 2  # failure 2: next try in 4 s
    for _ in range(10):
        clock.t += timedelta(seconds=60)
        box.flush()
    assert box.next_try is not None and box.next_try - clock.t == timedelta(seconds=60)  # capped
    api.up = True
    clock.t = box.next_try
    assert box.flush() and box.failures == 0
    assert len(api.requests) == 1 and box.pending() == 0


def test_outbox_drops_expired_signals_and_keeps_fresh_ones() -> None:
    box, api, clock = outbox()
    api.up = False
    box.add_signals([signal(NOW, "BTC")])
    clock.t += timedelta(minutes=10)
    box.add_signals([signal(clock.t, "ETH")])
    box.flush()
    clock.t = NOW + timedelta(minutes=16)  # BTC's signal expired at +15 min
    api.up = True
    assert box.flush()
    assert [s["coin"] for s in api.requests[0][1]["signals"]] == ["ETH"]


def test_outbox_retries_server_errors_and_drops_refused_requests() -> None:
    box, api, clock = outbox()
    api.code = 503
    box.add_signals([signal(NOW)])
    assert not box.flush() and box.pending() == 1
    api.code = 422  # refused for good: retrying won't help
    clock.t += timedelta(seconds=2)
    assert box.flush() and box.pending() == 0


def test_outbox_never_logs_the_token(caplog: Any) -> None:
    box, api, clock = outbox()
    api.up = False
    box.add_signals([signal(NOW)])
    with caplog.at_level("DEBUG"):
        box.flush()
        api.up, api.code = True, 401
        clock.t += timedelta(seconds=2)
        box.flush()
    assert caplog.text and "secret-token" not in caplog.text
