"""Test it first (osprey_api/stocktests.py) through the engine's endpoints, the daily bars engine-stocks reads
(GET /internal/stocks/daily, from FakeAlpaca's seeded bars) and the Alpaca daily-bars adapter (an httpx mock
transport, no network).

The test clock starts on Monday 2026-11-30 at 07:00 New York (12:00 UTC): a test asked now ends on Friday 2026-11-27.
"""

from datetime import UTC, date, datetime, timedelta
from typing import Any

import httpx
import pytest
from conftest import ENGINE_TOKEN, Env, save_fixture
from fakes import NEW_YORK, synthetic_daily
from fastapi.testclient import TestClient

from osprey_api import stocks, stocktests
from osprey_api.alpaca import DATA_URL, AlpacaMarket, key_headers
from osprey_api.broker import BrokerError

ENGINE = {"Authorization": f"Bearer {ENGINE_TOKEN}"}
SETTINGS = {"holdings": [{"symbol": "SPY", "pct": 50}, {"symbol": "VXUS", "pct": 20}, {"symbol": "BND", "pct": 30}],
            "protectPct": 50, "dropGuardPct": 15, "bandPct": 25, "bandPoints": 0}
OTHER = {"holdings": [{"symbol": "SPY", "pct": 60}, {"symbol": "BND", "pct": 40}], "protectPct": 0,
         "dropGuardPct": 0, "bandPct": 25}
# What engine-stocks posts back for a finished test (the shape of StockTestResult in packages/shared/src/api.ts).
RESULT: dict[str, Any] = {
    "from": "2019-03-01", "to": "2026-11-27", "years": 7.74, "startUsd": 10000.0,
    "mix": {"endUsd": 17321.4, "yearlyPct": 7.36, "worstDropPct": 17.9, "worstDropFrom": "2020-02-19",
            "worstDropTo": "2020-03-23"},
    "sp500": {"endUsd": 26350.1, "yearlyPct": 13.32, "worstDropPct": 33.7, "worstDropFrom": "2020-02-19",
              "worstDropTo": "2020-03-23"},
    "points": [{"at": "2019-03-01", "mix": 10000.0, "sp500": 10000.0},
               {"at": "2019-03-08", "mix": 9951.2, "sp500": 9790.4},
               {"at": "2026-11-27", "mix": 17321.4, "sp500": 26350.1}],
    "shortHistory": [{"symbol": "VXUS", "since": "2019-03-01"}],
    "trades": 141, "costBps": 5.0,
}

# The power tools' extras (docs/power-user-tools.md), as engine-stocks adds them.
EXTRAS: dict[str, Any] = {
    "range": {"typicalYearlyPct": 6.1, "badYearlyPct": 1.2, "worst20YearlyPct": -0.4, "worstDropPct": 28.5,
              "sharpe": 0.71, "sp500Sharpe": 0.82, "paths": 2000, "blockSessions": 20},
    "doubleCosts": {"mix": {**RESULT["mix"], "endUsd": 16900.0, "yearlyPct": 7.01}, "trades": 141, "costBps": 10.0},
    "nearby": {"mode": "grid", "settings": [{"key": "bandPct", "label": "Drift band", "value": 25}],
               "pick": {"bandPct": 25}, "verdict": "solid", "keepPct": 70.0,
               "cells": [{"values": {"bandPct": 20}, "yearlyPct": 7.1, "worstDropPct": 18.2, "keptPct": 96.5,
                          "skipped": None},
                         {"values": {"bandPct": 30}, "yearlyPct": None, "worstDropPct": None, "keptPct": None,
                          "skipped": "out of time"}]},
}


def ask(user: TestClient, settings: dict[str, Any] | None = None) -> httpx.Response:
    return user.post("/api/stocks/tests", json={"settings": settings or SETTINGS})


def asked(user: TestClient, settings: dict[str, Any] | None = None) -> dict[str, Any]:
    r = ask(user, settings)
    assert r.status_code == 200, r.text
    out: dict[str, Any] = r.json()
    return out


def look(user: TestClient, test_id: str) -> dict[str, Any]:
    r = user.get(f"/api/stocks/tests/{test_id}")
    assert r.status_code == 200, r.text
    out: dict[str, Any] = r.json()
    return out


def claim(env: Env) -> dict[str, Any] | None:
    r = env.client.post("/api/internal/stocks/tests/claim", headers=ENGINE)
    assert r.status_code == 200, r.text
    out: dict[str, Any] | None = r.json()["test"]
    return out


def answer(env: Env, test_id: str, **body: Any) -> httpx.Response:
    return env.client.post(f"/api/internal/stocks/tests/{test_id}", headers=ENGINE, json=body)


def error(r: httpx.Response) -> tuple[int, str, str]:
    e = r.json()["error"]
    return r.status_code, e["code"], e["message"]


def at(env: Env, year: int, month: int, day: int, hour: int) -> None:
    env.clock.set(datetime(year, month, day, hour, tzinfo=NEW_YORK).astimezone(UTC))
    env.prices.refresh_quotes(env.clock.now())


def start_own(user: TestClient, test_id: str | None, settings: dict[str, Any] | None = None) -> httpx.Response:
    return user.post("/api/stocks/subscriptions", json={"mix": "own-stocks", "allocationUsd": 1000,
                                                        "settings": settings or SETTINGS, "testId": test_id})


# --- Test it first ---

def test_a_test_runs_on_the_engine_and_unlocks_the_start(env: Env, user: TestClient) -> None:
    t = asked(user)
    assert t["status"] == "waiting" and t["result"] is None and t["error"] is None
    assert t["settings"] == SETTINGS and t["createdAt"] == "2026-11-30T12:00:00Z"
    assert error(start_own(user, t["id"]))[1] == "test_needed"  # not finished yet

    got = claim(env)
    assert got == {"id": t["id"], "kind": "mix", "settings": SETTINGS, "end": "2026-11-27"}
    assert claim(env) is None  # one claim at a time: it is leased
    assert look(user, t["id"])["status"] == "running"

    r = answer(env, t["id"], result=RESULT | EXTRAS)
    assert r.status_code == 200 and r.json() == {"ok": True}
    done = look(user, t["id"])
    assert done["status"] == "done" and done["result"] == RESULT | EXTRAS and done["error"] is None
    save_fixture("stock-test", done)

    assert answer(env, t["id"], error="Something else.").json() == {"ok": False}  # done stays done
    assert look(user, t["id"]) == done
    r = start_own(user, t["id"])
    assert r.status_code == 200, r.text
    assert r.json()["mix"] == "own-stocks"
    assert error(start_own(user, t["id"], OTHER))[1] == "test_needed"  # a test is for its own settings only


def test_the_same_settings_within_a_day_give_the_same_test(env: Env, user: TestClient) -> None:
    at(env, 2026, 12, 5, 12)  # Saturday noon: the last session is Friday's until Monday
    t = asked(user)
    same = {"holdings": [{"symbol": "spy", "pct": 50}, {"symbol": "vxus", "pct": 20}, {"symbol": "bnd", "pct": 30}],
            "protectPct": 50, "dropGuardPct": 15}  # lower case, and the band left at its default
    assert asked(user, same)["id"] == t["id"]
    assert error(ask(user, OTHER)) == (400, "test_running", stocktests.STILL_RUNNING)

    assert claim(env) is not None and answer(env, t["id"], result=RESULT).json() == {"ok": True}
    assert asked(user)["id"] == t["id"]  # a done test is reused
    other = asked(user, OTHER)  # nothing in flight now
    assert other["id"] != t["id"] and other["status"] == "waiting"
    assert claim(env) is not None and answer(env, other["id"], error="Not enough history.").json() == {"ok": True}

    at(env, 2026, 12, 6, 11)  # 23 hours on: still the same
    assert asked(user)["id"] == t["id"]
    at(env, 2026, 12, 6, 13)  # 25 hours on: a new test
    again = asked(user)
    assert again["id"] != t["id"] and again["status"] == "waiting"


def test_a_test_not_back_in_time_is_offered_again_then_fails(env: Env, user: TestClient) -> None:
    t = asked(user)
    assert claim(env) is not None
    env.advance(minutes=2)
    assert claim(env) is None  # the lease holds for 3 minutes
    env.advance(minutes=2)
    assert claim(env) == {"id": t["id"], "kind": "mix", "settings": SETTINGS, "end": "2026-11-27"}  # the second try
    env.advance(minutes=3)
    assert claim(env) is None  # no third try
    failed = look(user, t["id"])
    assert failed["status"] == "failed" and failed["error"] == stocktests.DIDNT_FINISH and failed["result"] is None

    again = asked(user)  # a test that didn't finish isn't reused: asking again runs it again
    assert again["id"] != t["id"] and again["status"] == "waiting"
    assert answer(env, t["id"], result=RESULT).json() == {"ok": True}  # a late result still counts
    assert look(user, t["id"])["status"] == "done"


def test_a_test_nobody_claims_fails_after_ten_minutes(env: Env, user: TestClient) -> None:
    t = asked(user)
    env.advance(minutes=9)
    assert look(user, t["id"])["status"] == "waiting"
    env.advance(minutes=1)
    assert look(user, t["id"])["error"] == stocktests.DIDNT_FINISH
    assert start_own(user, t["id"]).status_code == 200  # a failed test never blocks the start


def test_the_engines_error_is_shown_as_it_is(env: Env, user: TestClient) -> None:
    t = asked(user)
    assert answer(env, t["id"], error="Not yet.").json() == {"ok": False}  # never claimed
    assert claim(env) is not None
    text = "Not enough history: VXUS has only 8 months of prices here."
    assert answer(env, t["id"], error=text).json() == {"ok": True}
    got = look(user, t["id"])
    assert (got["status"], got["error"], got["result"]) == ("failed", text, None)


def test_the_power_tools_extras_are_kept_and_an_older_answer_has_none(env: Env, user: TestClient) -> None:
    t = asked(user)
    assert claim(env) is not None
    assert answer(env, t["id"], result=RESULT | {"nearby": {**EXTRAS["nearby"], "verdict": "lucky"}}).status_code == 422
    assert answer(env, t["id"], result=RESULT | EXTRAS).json() == {"ok": True}
    assert look(user, t["id"])["result"] == RESULT | EXTRAS
    other = asked(user, OTHER)
    assert claim(env) is not None and answer(env, other["id"], result=RESULT).json() == {"ok": True}
    assert look(user, other["id"])["result"] == RESULT  # no nulls added for the extras an older engine leaves out


def test_the_engines_answers_are_checked(env: Env, user: TestClient) -> None:
    t = asked(user)
    assert env.client.post("/api/internal/stocks/tests/claim").status_code == 401
    assert env.client.post(f"/api/internal/stocks/tests/{t['id']}", json={"error": "x"}).status_code == 401
    assert claim(env) is not None
    assert error(answer(env, t["id"], result=RESULT, error="x"))[:2] == (400, "bad_answer")
    assert error(answer(env, t["id"]))[:2] == (400, "bad_answer")
    assert answer(env, t["id"], result=RESULT | {"extra": 1}).status_code == 422
    assert answer(env, t["id"], result=RESULT | {"to": "not a date"}).status_code == 422
    assert answer(env, t["id"], result={**RESULT, "mix": {**RESULT["mix"], "worstDropPct": -3}}).status_code == 422
    assert answer(env, "no-such-test", result=RESULT).status_code == 404
    assert look(user, t["id"])["status"] == "running"  # nothing above changed it


def test_asking_for_a_test_is_checked(env: Env, user: TestClient) -> None:
    over = {"holdings": [{"symbol": "SPY", "pct": 70}, {"symbol": "BND", "pct": 34}]}
    assert error(ask(user, over)) == (
        400, "bad_settings", "Your holdings add up to 104%. Make them 100% or less; the rest stays in cash.")
    assert error(ask(user, {"holdings": [{"symbol": "ZZZZ", "pct": 50}]})) == (
        400, "bad_settings", "ZZZZ can't be traded here.")
    t = asked(user)
    assert env.device_client().get(f"/api/stocks/tests/{t['id']}").status_code == 404  # someone else's
    assert user.get("/api/stocks/tests/no-such-test").status_code == 404
    stocks.set_stocks(stocks.StockService(None, None))
    assert error(ask(user))[:2] == (503, "stocks_off")


# --- daily bars for engine-stocks ---

# --- Test it first for a stock rule ---

RULE = {"template": "buy_the_dip", "symbols": ["SPY", "VXUS"], "params": {"stopLossPct": 10}, "allocationUsd": 1000}
RULE_FULL = {"template": "buy_the_dip", "symbols": ["SPY", "VXUS"],
             "params": {"dropPct": 5, "lookbackDays": 20, "buyPctOfCash": 25, "furtherDropPct": 5, "maxPctOfCash": 100,
                        "stopLossPct": 10}, "allocationUsd": 1000}


def ask_rule(user: TestClient, rule: dict[str, Any]) -> httpx.Response:
    return user.post("/api/stocks/rules/tests", json={"rule": rule})


def start_rule(user: TestClient, test_id: str | None, rule: dict[str, Any] | None = None) -> httpx.Response:
    return user.post("/api/stocks/rules", json={**(rule or RULE), "testId": test_id})


def test_a_rule_test_runs_on_the_engine_and_unlocks_the_rule(env: Env, user: TestClient) -> None:
    r = ask_rule(user, RULE)
    assert r.status_code == 200, r.text
    t = r.json()
    assert t["status"] == "waiting" and t["rule"] == RULE_FULL and t["result"] is None and t["error"] is None
    assert ask_rule(user, {**RULE, "symbols": ["spy", "vxus"]}).json()["id"] == t["id"]  # the same settings
    assert error(ask(user)) == (400, "test_running", stocktests.STILL_RUNNING)  # one test at a time, mix or rule
    assert error(ask_rule(user, {**RULE, "allocationUsd": 2000})) == (400, "test_running", stocktests.STILL_RUNNING)
    assert user.get(f"/api/stocks/tests/{t['id']}").status_code == 404  # not a stock mix's test
    assert error(start_rule(user, t["id"]))[1] == "test_needed"  # not finished yet

    assert claim(env) == {"id": t["id"], "kind": "rule", "rule": RULE_FULL, "end": "2026-11-27"}
    assert answer(env, t["id"], result=RESULT | {"startUsd": 1000.0}).json() == {"ok": True}
    done = user.get(f"/api/stocks/rules/tests/{t['id']}").json()
    assert done["status"] == "done" and done["result"]["startUsd"] == 1000 and done["rule"] == RULE_FULL
    save_fixture("stock-rule-test", done)
    assert ask_rule(user, RULE).json()["id"] == t["id"]  # reused for a day

    assert error(start_own(user, t["id"]))[1] == "test_needed"  # never Your own stock mix's test
    assert error(start_rule(user, t["id"], {**RULE, "allocationUsd": 2000}))[1] == "test_needed"  # other money
    r = start_rule(user, t["id"])
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "Buy the SPY and VXUS dip"


def test_asking_for_a_rule_test_is_checked(env: Env, user: TestClient) -> None:
    assert error(ask_rule(user, {**RULE, "params": {}})) == (
        400, "bad_settings", "Every rule needs a stop-loss: pick how far below the buy price to sell (2% to 50%).")
    assert error(ask_rule(user, {**RULE, "symbols": ["SPY", "NOPE"]})) == (
        400, "bad_settings", "NOPE can't be traded here.")
    assert error(ask_rule(user, {**RULE, "template": "nope"}))[1] == "bad_settings"
    t = asked(user)  # a mix's test
    assert user.get(f"/api/stocks/rules/tests/{t['id']}").status_code == 404  # not a rule's
    take = ask_rule(user, {"template": "take_profit", "symbols": ["AAPL"]})
    assert error(take) == (400, "test_running", stocktests.STILL_RUNNING)
    claim(env)
    answer(env, t["id"], error="Not enough history.")
    got = ask_rule(user, {"template": "take_profit", "symbols": ["AAPL"]}).json()
    assert got["rule"] == {"template": "take_profit", "symbols": ["AAPL"], "params": {"risePct": 20, "sellPct": 25},
                           "allocationUsd": 0}
    assert claim(env) == {"id": got["id"], "kind": "rule", "rule": got["rule"], "end": "2026-11-27"}


def daily(env: Env, symbols: str, end: str, sessions: int, auth: bool = True) -> httpx.Response:
    return env.client.get("/api/internal/stocks/daily", params={"symbols": symbols, "end": end, "sessions": sessions},
                          headers=ENGINE if auth else {})


def test_daily_bars_are_closed_sessions_fetched_once_a_day(env: Env) -> None:
    env.alpaca.daily_since["VXUS"] = date(2019, 3, 1)  # a young holding
    assert daily(env, "SPY", "2026-11-27", 240, auth=False).status_code == 401
    r = daily(env, "spy,BND,VXUS,ZZZZ,SPY", "2026-11-30", 2900)
    assert r.status_code == 200, r.text
    got = r.json()
    assert got["asOf"] == "2026-11-29" and got["missing"] == ["ZZZZ"]  # Monday 07:00: yesterday at the latest
    spy = got["bars"]["SPY"]
    assert len(spy) == 2900 and spy[-1][0] == "2026-11-27"  # Friday's: the last closed session
    want = synthetic_daily("SPY", date(2026, 11, 27))[-2900:]
    assert spy == [[b.day.isoformat(), b.open, b.high, b.low, b.close] for b in want]
    assert got["bars"]["VXUS"][0][0] == "2019-03-01" and len(got["bars"]["VXUS"]) < 2900
    calls = list(env.alpaca.daily_calls)
    assert len(calls) == 1 and calls[0][1:] == (date(2026, 11, 29) - timedelta(days=4215), date(2026, 11, 29))

    short = daily(env, "SPY,ZZZZ", "2026-11-20", 5).json()  # an earlier end; nothing fetched again
    assert short["asOf"] == "2026-11-20" and [row[0] for row in short["bars"]["SPY"]] == [
        "2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20"]
    assert env.alpaca.daily_calls == calls

    at(env, 2026, 12, 1, 17)  # Tuesday after the close: a new day fetches again, still up to yesterday
    nxt = daily(env, "SPY", "2026-12-01", 240).json()
    assert nxt["asOf"] == "2026-11-30" and nxt["bars"]["SPY"][-1][0] == "2026-11-30"
    assert len(env.alpaca.daily_calls) == 2


def test_daily_bars_asks_are_checked(env: Env) -> None:
    assert daily(env, "SPY", "2026-11-27", 2901).status_code == 422
    assert daily(env, "SPY", "2026-11-27", 0).status_code == 422
    assert daily(env, "SPY", "27/11/2026", 10).status_code == 422
    assert error(daily(env, "SPY;DROP", "2026-11-27", 10))[:2] == (400, "bad_symbols")
    assert error(daily(env, ",".join(f"S{i}" for i in range(41)), "2026-11-27", 10))[:2] == (400, "bad_symbols")
    env.alpaca.down = True
    assert error(daily(env, "SPY", "2026-11-27", 10))[:2] == (503, "broker_unavailable")
    stocks.set_stocks(stocks.StockService(None, None))
    assert error(daily(env, "SPY", "2026-11-27", 10))[:2] == (503, "stocks_off")


# --- the Alpaca adapter, against Alpaca's documented answers (no network) ---

def test_alpaca_daily_bars_batch_symbols_and_follow_pages() -> None:
    seen: list[httpx.Request] = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append(req)
        assert req.url.path == "/v2/stocks/bars"
        first = req.url.params["symbols"].split(",")[0]
        if "page_token" not in req.url.params:
            return httpx.Response(200, json={"bars": {first: [
                {"t": "2025-12-02T05:00:00Z", "o": 10, "h": 11, "l": 9.5, "c": 10.5, "v": 100, "n": 5, "vw": 10.2},
                {"t": "2025-12-01T05:00:00Z", "o": 9, "h": 10, "l": 8.5, "c": 9.5, "v": 100, "n": 5, "vw": 9.2}]},
                "next_page_token": "page-2"})
        return httpx.Response(200, json={"bars": {first: [
            {"t": "2025-12-03T05:00:00Z", "o": 10.5, "h": 12, "l": 10, "c": 11.5, "v": 100, "n": 5, "vw": 11}],
            "S01": None}, "next_page_token": None})

    headers = key_headers("KEY-ID", "SECRET")
    market = AlpacaMarket(headers, data=httpx.Client(base_url=DATA_URL, transport=httpx.MockTransport(handler),
                                                     headers=headers))
    symbols = [f"S{i:02d}" for i in range(45)]
    got = market.daily(symbols, date(2025, 12, 1), date(2026, 11, 27))

    assert len(seen) == 4  # two batches, two pages each
    assert [len(r.url.params["symbols"].split(",")) for r in seen] == [40, 40, 5, 5]
    assert [r.url.params.get("page_token") for r in seen] == [None, "page-2", None, "page-2"]
    for r in seen:
        p = r.url.params
        assert (p["timeframe"], p["adjustment"], p["feed"], p["limit"]) == ("1Day", "all", "sip", "10000")
        assert (p["start"], p["end"]) == ("2025-12-01T05:00:00Z", "2026-11-28T01:00:00Z")  # midnight to 8 pm, New York
        assert r.url.host == "data.alpaca.markets" and r.headers["APCA-API-KEY-ID"] == "KEY-ID"
        assert "SECRET" not in str(r.url) and "KEY-ID" not in str(r.url)
    assert sorted(got) == ["S00", "S40"]
    assert [(b.day, b.open, b.high, b.low, b.close) for b in got["S00"]] == [
        (date(2025, 12, 1), 9.0, 10.0, 8.5, 9.5), (date(2025, 12, 2), 10.0, 11.0, 9.5, 10.5),
        (date(2025, 12, 3), 10.5, 12.0, 10.0, 11.5)]


@pytest.mark.parametrize("status", [403, 422])
def test_alpaca_daily_bars_fall_back_to_iex_when_sip_is_refused(status: int) -> None:
    feeds: list[str] = []

    def handler(req: httpx.Request) -> httpx.Response:
        feeds.append(req.url.params["feed"])
        if req.url.params["feed"] == "sip":
            return httpx.Response(status, json={"message": "subscription does not permit querying recent SIP data"})
        return httpx.Response(200, json={"bars": {"SPY": [
            {"t": "2026-11-27T05:00:00Z", "o": 600, "h": 605, "l": 598, "c": 603, "v": 100, "n": 5, "vw": 601}]},
            "next_page_token": None})

    market = AlpacaMarket({}, data=httpx.Client(base_url=DATA_URL, transport=httpx.MockTransport(handler)))
    got = market.daily(["SPY"], date(2025, 12, 1), date(2026, 11, 27))

    assert feeds == ["sip", "iex"]
    assert [(b.day, b.close) for b in got["SPY"]] == [(date(2026, 11, 27), 603.0)]


def test_alpaca_daily_bars_a_refused_key_is_not_asked_again() -> None:
    feeds: list[str] = []

    def handler(req: httpx.Request) -> httpx.Response:
        feeds.append(req.url.params["feed"])
        return httpx.Response(401, json={"message": "unauthorized."})

    market = AlpacaMarket({}, data=httpx.Client(base_url=DATA_URL, transport=httpx.MockTransport(handler)))
    with pytest.raises(BrokerError):
        market.daily(["SPY"], date(2025, 12, 1), date(2026, 11, 27))
    assert feeds == ["sip"]


def test_alpaca_daily_bars_stop_on_endless_pages() -> None:
    def handler(req: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"bars": {}, "next_page_token": "again"})

    market = AlpacaMarket({}, data=httpx.Client(base_url=DATA_URL, transport=httpx.MockTransport(handler)))
    with pytest.raises(BrokerError):
        market.daily(["SPY"], date(2025, 12, 1), date(2026, 11, 27))
