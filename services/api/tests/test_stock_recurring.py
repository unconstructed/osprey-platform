"""Recurring stock buys (osprey_api/stockrecurring.py): the schedule at the market open, Auto-trade and Approve each
trade, Skip, the lapse at the close, pausing and the access tier, on Alpaca paper (FakeAlpaca, whose market keeps
New York hours by the test clock).

The test clock starts on Monday 2026-11-30 at 07:00 New York (12:00 UTC); the market opens at 9:30.
"""

from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
from conftest import QUIZ_EXPERIENCED, Env, save_fixture, take_quiz
from fakes import NEW_YORK
from fastapi.testclient import TestClient

from osprey_api import scheduler
from osprey_api.stockrecurring import next_run


@pytest.fixture(autouse=True)
def _market(env: Env) -> None:
    env.alpaca.now = env.clock.now  # the market's hours follow the test clock


def ny(day: int, hour: int, minute: int = 0, month: int = 12) -> datetime:
    return datetime(2026, month, day, hour, minute, tzinfo=NEW_YORK).astimezone(UTC)


def at(env: Env, day: int, hour: int, minute: int = 0, month: int = 12) -> datetime:
    t = ny(day, hour, minute, month)
    env.clock.set(t)
    env.prices.refresh_quotes(t)
    return t


def run(env: Env) -> None:
    scheduler.run_job("stock_recurring_buys", env.clock.now())


def make(user: TestClient, **kw: Any) -> httpx.Response:
    return user.post("/api/stocks/recurring", json={"symbol": "SPY", "usd": 50, "every": "day", **kw})


def made(user: TestClient, **kw: Any) -> dict[str, Any]:
    r = make(user, **kw)
    assert r.status_code == 200, r.text
    out: dict[str, Any] = r.json()
    return out


def error(r: httpx.Response) -> tuple[str, str]:
    e = r.json()["error"]
    return e["code"], e["message"]


def titles(user: TestClient) -> list[str]:
    return [a["title"] for a in user.get("/api/activity").json()]


def mine(user: TestClient) -> dict[str, Any]:
    out: dict[str, Any] = user.get("/api/stocks/recurring").json()[0]
    return out


def test_the_schedule_runs_at_the_open_on_weekdays() -> None:
    assert next_run("day", None, ny(4, 10)) == ny(7, 9, 35)  # Friday after the open: Monday
    assert next_run("day", None, ny(1, 9, 0)) == ny(1, 9, 35)  # Tuesday before the open: today
    assert next_run("week", 2, ny(1, 9, 0)) == ny(2, 9, 35)  # Wednesdays
    assert next_run("week", 1, ny(1, 9, 35)) == ny(8, 9, 35)  # strictly after
    assert next_run("month", None, ny(30, 7, month=11)) == ny(1, 9, 35)  # the 1st, a Tuesday
    assert next_run("month", None, ny(2, 10, month=7)) == ny(3, 9, 35, month=8)  # Aug 1 is a Saturday: Monday


def test_auto_trade_buys_at_the_open(env: Env, user: TestClient) -> None:
    assert error(make(user, mode="auto")) == (
        "permission_needed", "Auto-trade needs the auto-trading permission. Turn it on in Account, or start with "
                             "Approve each trade.")
    assert user.post("/api/permission/grant", json={}).status_code == 200
    rb = made(user, mode="auto")
    assert rb["nextRunAt"] == "2026-11-30T14:35:00Z" and rb["waiting"] is None
    run(env)  # 07:00: not due
    assert env.alpaca.placed == []
    at(env, 30, 9, 36, month=11)
    run(env)
    assert [p[1:3] for p in env.alpaca.placed] == [("SPY", "buy")]
    assert mine(user)["nextRunAt"] == "2026-12-01T14:35:00Z"
    assert "Recurring buy sent: buy $50.00 of SPY" in titles(user)
    run(env)  # once a run
    assert len(env.alpaca.placed) == 1


def test_auto_trade_without_the_permission_waits_for_your_ok(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant", json={"maxPerTradeUsd": 40})
    made(user, mode="auto")
    at(env, 30, 9, 36, month=11)
    run(env)  # over the permission's cap
    w = mine(user)["waiting"]
    assert w["until"] == "2026-11-30T21:00:00Z" and "cap of $40.00 a trade" in w["note"]
    assert env.alpaca.placed == []


def test_approve_each_trade_waits_then_sends(env: Env, user: TestClient) -> None:
    rb = made(user)
    r = user.post(f"/api/stocks/recurring/{rb['id']}/approve")
    assert error(r) == ("nothing_waiting", "Nothing is waiting for your OK on this recurring buy.")
    at(env, 30, 9, 36, month=11)
    run(env)
    assert mine(user)["waiting"]["since"] == "2026-11-30T14:36:00Z" and env.alpaca.placed == []
    save_fixture("stock-recurring", user.get("/api/stocks/recurring").json())
    inbox = user.get("/api/inbox").json()
    assert any(m["kind"] == "stock_recurring_waiting" and m["title"] == "Waiting for your OK: buy $50.00 of SPY"
               for m in inbox)
    r = user.post(f"/api/stocks/recurring/{rb['id']}/approve")
    assert r.status_code == 200, r.text
    assert r.json()["recurring"]["waiting"] is None
    assert [p[1:3] for p in env.alpaca.placed] == [("SPY", "buy")]
    assert "You approved: buy $50.00 of SPY" in titles(user)
    assert not any(m["kind"] == "stock_recurring_waiting" and not m["read"] for m in user.get("/api/inbox").json())


def test_skip_and_the_lapse_at_the_close(env: Env, user: TestClient) -> None:
    rb = made(user)
    at(env, 30, 9, 36, month=11)
    run(env)
    assert user.post(f"/api/stocks/recurring/{rb['id']}/skip").json()["waiting"] is None
    at(env, 1, 9, 36)
    run(env)
    assert mine(user)["waiting"] is not None
    at(env, 1, 16, 1)
    run(env)  # past the close
    assert mine(user)["waiting"] is None
    assert env.alpaca.placed == []
    t = titles(user)
    assert "Skipped: buy $50.00 of SPY" in t and "Lapsed: buy $50.00 of SPY" in t


def test_pause_cancels_what_waits_and_skips_runs(env: Env, user: TestClient) -> None:
    rb = made(user)
    at(env, 30, 9, 36, month=11)
    run(env)
    r = user.patch(f"/api/stocks/recurring/{rb['id']}", json={"status": "paused"})
    assert r.json()["status"] == "paused" and r.json()["waiting"] is None
    at(env, 1, 9, 36)
    run(env)
    assert mine(user)["waiting"] is None
    r = user.patch(f"/api/stocks/recurring/{rb['id']}", json={"status": "active", "every": "week", "weekday": 3})
    assert r.json()["nextRunAt"] == "2026-12-03T14:35:00Z"
    assert user.delete(f"/api/stocks/recurring/{rb['id']}").json() == {"ok": True}
    assert user.get("/api/stocks/recurring").json() == []


def test_checks_and_the_access_tier(env: Env, user: TestClient) -> None:
    assert error(make(user, usd=0.5))[0] == "too_small"
    assert error(make(user, every="hour"))[0] == "bad_schedule"
    assert error(make(user, every="week", weekday=5))[0] == "bad_weekday"
    assert error(make(user, symbol="NOPE"))[0] == "unknown_stock"
    assert error(make(user, symbol="AAPL"))[0] == "locked"  # Training wheels: funds only
    take_quiz(user, QUIZ_EXPERIENCED)
    assert made(user, symbol="aapl")["symbol"] == "AAPL"
