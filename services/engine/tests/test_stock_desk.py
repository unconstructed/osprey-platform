"""engine-stocks (stocks.py): the desk, the host (a fake sink, no network) and the worker (httpx MockTransport)."""

from __future__ import annotations

import json
import logging
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from typing import Any

import httpx
import pytest
from osprey_strategies import stock_mix

from osprey_engine import node, stocks, stocktest
from osprey_engine.api import Outbox
from osprey_engine.stocks import StockDesk, StockHost, StockWorker

NOW = datetime(2026, 12, 14, 15, 5, tzinfo=UTC)
STEADY = stock_mix.stock_mix_by_slug("stocks-steady").settings
UP = [400.0 + i for i in range(240)]  # SPY above its 200-day average: no gain protection
TOKEN = "engine-secret-token"


def job(run_id: str = "run-1", rev: str = "r1", state: dict[str, Any] | None = None,
        weights: dict[str, float] | None = None, settings: dict[str, Any] | None = None) -> dict[str, Any]:
    return {"id": run_id, "rev": rev, "asOf": "2026-12-11", "settings": settings or STEADY, "state": state or {},
            "book": {"weights": weights or {"cash": 1.0}, "value": 1000.0}}


def closes(_as_of: str) -> list[float]:
    return UP


# ------------------------------------------------------------------------------------------- the desk


def test_desk_decides_each_run_and_rev_once_and_again_for_a_new_rev() -> None:
    desk = StockDesk()
    first = desk.decide([job()], closes, NOW)
    assert len(first) == 1
    d = first[0]
    assert d["subscriptionId"] == "run-1" and d["rev"] == "r1" and d["at"] == "2026-12-14T15:05:00Z"
    assert d["targets"] == {"SPY": 0.35, "VXUS": 0.15, "BND": 0.4, "BIL": 0.1}
    assert d["reason"] == "Starting position: 35% SPY, 15% VXUS, 40% BND, 10% BIL."
    assert d["state"]["month"] == "2026-12"
    assert desk.decide([job()], closes, NOW + timedelta(seconds=5)) == []  # same rev: already decided
    assert len(desk.decide([job(rev="r2")], closes, NOW + timedelta(seconds=10))) == 1  # new rev
    # Still listed with the same rev 15 minutes on: the API never got it, so it is decided again (same answer).
    again = desk.decide([job(rev="r2")], closes, NOW + timedelta(minutes=16))
    assert len(again) == 1 and again[0]["targets"] == d["targets"]


def test_a_quiet_session_sends_its_state_with_targets_none() -> None:
    desk = StockDesk()
    state = stock_mix.decide(UP, STEADY, {}, {}, 1000.0, date(2026, 12, 10)).state  # started this month
    weights = {"SPY": 0.35, "VXUS": 0.15, "BND": 0.4, "BIL": 0.1, "cash": 0.0}
    out = desk.decide([job(state=state, weights=weights)], closes, NOW)
    assert len(out) == 1
    assert out[0]["targets"] is None and out[0]["reason"] is None and out[0]["state"]["month"] == "2026-12"


def test_a_run_waits_for_the_closes_and_one_bad_run_does_not_stop_the_others(caplog: pytest.LogCaptureFixture
                                                                              ) -> None:
    desk = StockDesk()
    asked: list[str] = []

    def none(as_of: str) -> list[float] | None:
        asked.append(as_of)
        return None

    assert desk.decide([job()], none, NOW) == [] and asked == ["2026-12-11"]
    bad = job("run-bad", settings={"holdings": [{"symbol": "SPY", "pct": 120}]})
    with caplog.at_level(logging.WARNING):
        out = desk.decide([bad, job()], closes, NOW)  # decided now that the closes are here
        assert desk.decide([bad], closes, NOW + timedelta(minutes=20)) == []
    assert [d["subscriptionId"] for d in out] == ["run-1"]
    assert sum("run-bad" in r.message for r in caplog.records) == 1  # logged once per rev
    desk.decide([], closes, NOW)
    assert desk.done == {} and desk.refused == {}  # runs off the list are forgotten


# ------------------------------------------------------------------------------------------- the host


class Sink:
    def __init__(self, jobs: list[dict[str, Any]]) -> None:
        self.jobs = jobs
        self.sent: list[dict[str, Any]] = []

    def work(self) -> tuple[int, list[dict[str, Any]]]:
        return 1, self.jobs

    def add_decisions(self, decisions: list[dict[str, Any]]) -> None:
        self.sent.extend(decisions)


def no_network(request: httpx.Request) -> httpx.Response:
    raise AssertionError(f"the host must not call {request.url}")


def test_host_decides_from_memory_only() -> None:
    worker = StockWorker("http://api.test/api", TOKEN, client=httpx.Client(transport=httpx.MockTransport(no_network)))
    sink = Sink([job()])
    host = StockHost(sink, worker)
    assert host.serve(NOW) == 0 and sink.sent == []  # SPY's closes aren't here yet: asked for, no call made
    assert worker.wanted == {"2026-12-11"}
    worker.spy["2026-12-11"] = UP
    assert host.serve(NOW) == 1 and sink.sent[0]["subscriptionId"] == "run-1"
    assert host.serve(NOW) == 0  # decided once


# ------------------------------------------------------------------------------------------- the worker


def daily_rows(n: int, end: date = date(2026, 12, 11)) -> list[list[Any]]:
    days: list[date] = []
    d = end
    while len(days) < n:
        if d.weekday() < 5:
            days.append(d)
        d -= timedelta(days=1)
    return [[x.isoformat(), 400.0, 401.0, 399.0, 400.0 + i] for i, x in enumerate(reversed(days))]


class Api:
    """Stands in for the API's internal routes."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str, dict[str, Any]]] = []
        self.tests: list[dict[str, Any]] = []
        self.answers: list[tuple[str, dict[str, Any]]] = []
        self.daily_status = 200
        self.answer_status = 200
        self.spy_rows = 240

    def __call__(self, request: httpx.Request) -> httpx.Response:
        assert request.headers["Authorization"] == f"Bearer {TOKEN}"
        path = request.url.path.removeprefix("/api")
        params = dict(request.url.params)
        body = json.loads(request.content) if request.content else {}
        self.calls.append((request.method, path, params or body))
        if path == "/internal/stocks/daily":
            if self.daily_status != 200:
                return httpx.Response(self.daily_status, json={"code": "broker_unavailable"})
            symbols = params["symbols"].split(",")
            n = self.spy_rows if symbols == ["SPY"] else int(params["sessions"])
            bars = {s: daily_rows(n) for s in symbols if s != "XYZ"}
            return httpx.Response(200, json={"asOf": params["end"], "bars": bars,
                                             "missing": [s for s in symbols if s not in bars]})
        if path == "/internal/stocks/tests/claim":
            return httpx.Response(200, json={"test": self.tests.pop(0) if self.tests else None})
        if path.startswith("/internal/stocks/tests/"):
            if self.answer_status != 200:
                return httpx.Response(self.answer_status, json={"code": "nope"})
            self.answers.append((path.rsplit("/", 1)[1], body))
            return httpx.Response(200, json={"ok": True})
        return httpx.Response(404)


class Clock:
    def __init__(self) -> None:
        self.t = NOW

    def __call__(self) -> datetime:
        return self.t


def make_worker(api: Api, run_test: Callable[..., dict[str, Any]] | None = None) -> tuple[StockWorker, Clock]:
    clock = Clock()
    client = httpx.Client(transport=httpx.MockTransport(api))
    worker = StockWorker("http://api.test/api", TOKEN, client=client, now=clock,
                         run_test=run_test or (lambda s, b, e: {"from": "x", "to": "y", "trades": 3}))
    return worker, clock


def test_worker_fetches_spy_once_per_session() -> None:
    api = Api()
    worker, clock = make_worker(api)
    assert worker.closes("2026-12-11") is None
    worker.fetch_spy()
    worker.fetch_spy()
    spy_calls = [c for c in api.calls if c[1] == "/internal/stocks/daily"]
    assert spy_calls == [("GET", "/internal/stocks/daily", {"symbols": "SPY", "end": "2026-12-11", "sessions": "240"})]
    got = worker.closes("2026-12-11")
    assert got is not None and len(got) == 240 and got[-1] == 639.0
    for day in ("2026-12-14", "2026-12-15", "2026-12-16"):  # only the newest sessions are kept
        worker.closes(day)
    worker.fetch_spy()
    assert sorted(worker.spy) == ["2026-12-14", "2026-12-15", "2026-12-16"]


def test_worker_waits_and_asks_again_when_spy_is_short_or_the_api_fails() -> None:
    api = Api()
    api.spy_rows = 150  # under the 200-day average's warm-up: gain protection would read as off
    worker, clock = make_worker(api)
    worker.closes("2026-12-11")
    worker.fetch_spy()
    assert worker.closes("2026-12-11") is None
    worker.fetch_spy()
    assert len(api.calls) == 1  # waits a minute before asking again
    api.spy_rows, api.daily_status = 240, 503
    clock.t += timedelta(seconds=61)
    worker.fetch_spy()
    assert worker.closes("2026-12-11") is None and len(api.calls) == 2
    api.daily_status = 200
    clock.t += timedelta(seconds=61)
    worker.fetch_spy()
    assert worker.closes("2026-12-11") is not None


TEST: dict[str, Any] = {
    "id": "t-1",
    "settings": {"holdings": [{"symbol": "VOO", "pct": 60}, {"symbol": "BND", "pct": 40}], "protectPct": 50,
                 "dropGuardPct": 0, "bandPct": 25},
    "end": "2026-12-11",
}


def test_worker_claims_one_test_at_a_time_and_posts_its_result() -> None:
    api = Api()
    api.tests = [dict(TEST), {**TEST, "id": "t-2"}]
    seen: list[Any] = []

    def fake_run(settings: dict[str, Any], bars: dict[str, list[stocktest.Day]], end: date) -> dict[str, Any]:
        seen.append((settings, sorted(bars), end, len(bars["SPY"])))
        return {"from": "2016-12-12", "to": "2026-12-11", "trades": 7}

    worker, clock = make_worker(api, fake_run)
    worker.test()
    daily = [c for c in api.calls if c[1] == "/internal/stocks/daily"]
    assert daily == [("GET", "/internal/stocks/daily",
                      {"symbols": "VOO,BND,BIL,SPY", "end": "2026-12-11", "sessions": str(stocktest.SESSIONS)})]
    assert seen == [(TEST["settings"], ["BIL", "BND", "SPY", "VOO"], date(2026, 12, 11), stocktest.SESSIONS)]
    assert api.answers == [("t-1", {"result": {"from": "2016-12-12", "to": "2026-12-11", "trades": 7}})]
    worker.test()
    assert len(api.answers) == 1  # the next claim waits 5 seconds
    clock.t += timedelta(seconds=5)
    worker.test()
    assert [a[0] for a in api.answers] == ["t-1", "t-2"] and worker.tests == 2


def test_worker_posts_the_reason_a_test_cannot_run() -> None:
    api = Api()
    api.tests = [{**TEST, "settings": {**TEST["settings"], "holdings": [{"symbol": "XYZ", "pct": 50}]}}]
    worker, _ = make_worker(api, stocktest.run_test)
    worker.test()
    assert api.answers == [("t-1", {"error": "Not enough history: XYZ has no prices here."})]


def test_worker_posts_a_plain_error_when_the_test_breaks(caplog: pytest.LogCaptureFixture) -> None:
    api = Api()
    api.tests = [dict(TEST)]

    def broken(*_args: Any) -> dict[str, Any]:
        raise RuntimeError("bug")

    worker, _ = make_worker(api, broken)
    with caplog.at_level(logging.INFO):
        worker.test()
    assert api.answers == [("t-1", {"error": "The test couldn't run. Try again."})]
    assert TOKEN not in caplog.text


def test_worker_posts_nothing_for_a_passing_problem_and_retries_an_answer(caplog: pytest.LogCaptureFixture) -> None:
    api = Api()
    api.tests = [dict(TEST), {**TEST, "id": "t-2"}]
    api.daily_status = 503  # the broker is down: the API offers the test again after its lease
    worker, clock = make_worker(api)
    worker.test()
    assert api.answers == [] and worker.answer is None
    api.daily_status, api.answer_status = 200, 503
    clock.t += timedelta(seconds=5)
    with caplog.at_level(logging.INFO):
        worker.test()  # t-2 runs, but its answer isn't taken
    assert worker.answer is not None and api.answers == []
    api.answer_status = 200
    clock.t += timedelta(seconds=1)
    worker.test()  # the answer goes first, before any new claim
    assert [a[0] for a in api.answers] == ["t-2"] and worker.answer is None
    assert TOKEN not in caplog.text
    # An answer the API refuses for good (a 4xx) is dropped; one it never takes is dropped after 10 minutes.
    api.tests, api.answer_status = [dict(TEST)], 422
    clock.t += timedelta(seconds=5)
    worker.test()
    assert worker.answer is None
    api.tests, api.answer_status = [dict(TEST)], 500
    clock.t += timedelta(seconds=5)
    worker.test()
    assert worker.answer is not None
    clock.t += timedelta(minutes=11)
    worker.test()
    assert worker.answer is None


# ------------------------------------------------------------------------------------------- with the outbox


def test_outbox_carries_the_stock_work_list_and_state_only_decisions() -> None:
    posted: list[dict[str, Any]] = []
    state = stock_mix.decide(UP, STEADY, {}, {}, 1000.0, date(2026, 12, 10)).state
    weights = {"SPY": 0.35, "VXUS": 0.15, "BND": 0.4, "BIL": 0.1, "cash": 0.0}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "GET":
            assert request.url.path == "/api/internal/strategies/stock-mix/work"
            return httpx.Response(200, json={"subscriptions": [job(state=state, weights=weights)]})
        posted.append(json.loads(request.content))
        return httpx.Response(200, json={"applied": 1, "dropped": 0})

    outbox = Outbox("http://api.test/api", TOKEN, stocks.ENGINE_SLUG, client=httpx.Client(
        transport=httpx.MockTransport(handler)), now=lambda: NOW)
    assert outbox.poll()
    worker, _ = make_worker(Api())
    worker.spy["2026-12-11"] = UP
    host = StockHost(outbox, worker)
    assert host.serve(NOW) == 1
    assert outbox.flush()
    assert len(posted) == 1 and posted[0]["decisions"][0]["targets"] is None
    assert posted[0]["decisions"][0]["state"]["month"] == "2026-12"


def test_node_main_runs_engine_stocks_for_stock_mix(monkeypatch: pytest.MonkeyPatch) -> None:
    called: list[bool] = []

    def fake_main() -> int:
        called.append(True)
        return 0

    monkeypatch.setattr(stocks, "main", fake_main)
    assert node.main(["--strategy", "stock-mix"]) == 0 and called == [True]
    with pytest.raises(SystemExit):
        node.main(["--strategy", "stocks-steady"])  # the stock mixes all run in engine-stocks
