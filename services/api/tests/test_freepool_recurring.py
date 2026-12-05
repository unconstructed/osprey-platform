"""Recurring buys: schedules, validation, due runs in Auto and Approve, pause and delete."""

from datetime import UTC, datetime

from conftest import T0, Env, save_fixture
from fastapi.testclient import TestClient
from test_trading_risk import kinds

from osprey_api import scheduler
from osprey_api.freepool.recurring import next_run


def at(year: int, month: int, day: int, hour: int = 0, minute: int = 0, second: int = 0) -> datetime:
    return datetime(year, month, day, hour, minute, second, tzinfo=UTC)


def test_next_run_for_each_schedule() -> None:
    assert T0.weekday() == 0  # T0 is Monday 2026-11-30 12:00 UTC
    assert next_run("hour", None, None, T0) == at(2026, 11, 30, 13)
    assert next_run("hour", None, None, at(2026, 11, 30, 23, 59)) == at(2026, 12, 1, 0)
    assert next_run("day", None, 14, T0) == at(2026, 11, 30, 14)
    assert next_run("day", None, 12, T0) == at(2026, 12, 1, 12)  # strictly after
    assert next_run("day", None, 9, T0) == at(2026, 12, 1, 9)
    assert next_run("week", 4, 14, T0) == at(2026, 12, 4, 14)  # Friday
    assert next_run("week", 0, 14, T0) == at(2026, 11, 30, 14)
    assert next_run("week", 0, 9, T0) == at(2026, 12, 7, 9)
    assert next_run("month", None, 9, T0) == at(2026, 12, 1, 9)
    assert next_run("month", None, 9, at(2026, 12, 15)) == at(2027, 1, 1, 9)
    assert next_run("month", None, 9, at(2026, 12, 1, 8)) == at(2026, 12, 1, 9)


def test_validation_and_crud(env: Env, user: TestClient) -> None:
    def err(body: dict[str, object]) -> str:
        r = user.post("/api/recurring", json={"coin": "BTC", "usd": 25, "every": "day", "hourUtc": 9} | body)
        assert r.status_code == 400, r.text
        out: str = r.json()["error"]["message"]
        return out

    assert "hour of the day" in err({"hourUtc": None})
    assert "day of the week" in err({"every": "week"})
    assert err({"coin": "SOL"}) == "SOL isn't part of your risk level (Steady), so it can't be bought automatically."
    assert err({"usd": 0.5}) == "The smallest recurring buy is $1."
    assert err({"every": "minute"}) == "Pick every hour, day, week or month."

    r = user.post("/api/recurring", json={"coin": "BTC", "usd": 25, "every": "week", "weekday": 4, "hourUtc": 14,
                                          "mode": "approve"})
    rb = r.json()
    assert rb["nextRunAt"] == "2026-12-04T14:00:00Z" and rb["status"] == "active" and rb["usd"] == 25
    hourly = user.post("/api/recurring", json={"coin": "ETH", "usd": 10.5, "every": "hour", "weekday": 3,
                                               "hourUtc": 5, "mode": "auto"}).json()
    assert hourly["weekday"] is None and hourly["hourUtc"] is None and hourly["nextRunAt"] == "2026-11-30T13:00:00Z"
    assert {x["id"] for x in user.get("/api/recurring").json()} == {hourly["id"], rb["id"]}
    changed = user.patch(f"/api/recurring/{rb['id']}", json={"every": "day", "hourUtc": 9}).json()
    assert changed["every"] == "day" and changed["weekday"] is None and changed["nextRunAt"] == "2026-12-01T09:00:00Z"
    assert user.delete(f"/api/recurring/{hourly['id']}").json() == {"ok": True}
    assert [x["id"] for x in user.get("/api/recurring").json()] == [rb["id"]]
    assert user.patch(f"/api/recurring/{hourly['id']}", json={"usd": 5}).status_code == 404
    assert env.device_client().delete(f"/api/recurring/{rb['id']}").status_code == 404  # not yours
    assert kinds(user)[:3] == ["rule_changed"] * 3
    assert user.get("/api/activity").json()[0]["title"] == "Recurring buy deleted: $10.50 of ETH every hour"
    save_fixture("recurring", user.get("/api/recurring").json())


def test_due_run_in_auto_fills_once_and_moves_on(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant")
    rb = user.post("/api/recurring", json={"coin": "BTC", "usd": 25, "every": "hour", "mode": "auto"}).json()
    scheduler.run_job("recurring_buys", env.clock.now())
    assert "trade" not in kinds(user)  # not due yet
    now = env.advance(hours=1, seconds=10)
    scheduler.run_job("recurring_buys", now)
    scheduler.run_job("recurring_buys", now)
    trades = [a for a in user.get("/api/activity").json() if a["kind"] == "trade"]
    assert len(trades) == 1 and trades[0]["why"] == "Your recurring buy: $25 of BTC every hour"
    assert trades[0]["fill"]["source"] == "recurring" and trades[0]["fill"]["usd"] == 25
    assert user.get("/api/recurring").json()[0]["nextRunAt"] == "2026-11-30T14:00:00Z"
    assert any(m["kind"] == "auto_fill" for m in user.get("/api/inbox").json())
    assert rb["mode"] == "auto"


def test_due_run_in_approve_waits_for_ok(env: Env, user: TestClient) -> None:
    user.post("/api/recurring", json={"coin": "BTC", "usd": 25, "every": "week", "weekday": 4, "hourUtc": 14,
                                      "mode": "approve"})
    env.clock.set(at(2026, 12, 4, 14, 0, 20))
    env.advance(seconds=0)
    scheduler.run_job("recurring_buys", env.clock.now())
    pending = user.get("/api/approvals?status=pending").json()
    assert len(pending) == 1 and pending[0]["why"] == "Your recurring buy: $25 of BTC every Friday"
    assert pending[0]["source"] == "recurring" and pending[0]["sourceName"] == "Recurring buy"
    assert pending[0]["expiresAt"] == "2026-12-04T14:30:20Z"
    r = user.post(f"/api/approvals/{pending[0]['id']}/approve").json()
    assert r["fill"]["usd"] == 25 and r["fill"]["why"] == pending[0]["why"]
    assert user.get("/api/recurring").json()[0]["nextRunAt"] == "2026-12-11T14:00:00Z"


def test_paused_buys_and_paused_users_skip_their_run(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant")
    rb = user.post("/api/recurring", json={"coin": "BTC", "usd": 25, "every": "hour", "mode": "auto"}).json()
    assert user.patch(f"/api/recurring/{rb['id']}", json={"status": "paused"}).json()["status"] == "paused"
    scheduler.run_job("recurring_buys", env.advance(hours=2))
    assert "trade" not in kinds(user) and "blocked" not in kinds(user)
    resumed = user.patch(f"/api/recurring/{rb['id']}", json={"status": "active"}).json()
    assert resumed["nextRunAt"] == "2026-11-30T15:00:00Z"  # from now, no catching up
    user.post("/api/me/pause")
    scheduler.run_job("recurring_buys", env.advance(hours=1))
    assert "trade" not in kinds(user)
    assert user.get("/api/recurring").json()[0]["nextRunAt"] == "2026-11-30T16:00:00Z"
