"""Approvals (approve, skip, late, expiry job), Pause everything, daily and weekly loss limits, permission expiry."""

from conftest import Env
from fastapi.testclient import TestClient
from sqlalchemy import select
from test_trading_risk import ADMIN, kinds, trade

from osprey_api import scheduler
from osprey_api.models import InboxMessage


def pending(user: TestClient) -> list[dict]:  # type: ignore[type-arg]
    out: list[dict] = user.get("/api/approvals?status=pending").json()  # type: ignore[type-arg]
    return out


def test_approve_skip_late_and_expiry(env: Env, user: TestClient) -> None:
    for day in ("d1", "d2", "d3", "d4"):
        assert trade(env, user, mode="approve", source_id="rb-1", decision_key=day).status == "pending"
    a1, a2, a3, a4 = reversed(pending(user))
    r = user.post(f"/api/approvals/{a1['id']}/approve").json()  # no permission needed: the user approves
    assert r["approval"]["status"] == "approved" and r["fill"]["usd"] == 100
    assert kinds(user)[:2] == ["approval_approved", "trade"]
    assert user.post(f"/api/approvals/{a2['id']}/skip").json()["approval"]["status"] == "skipped"
    env.client.post("/api/admin/kill-switch", json={"on": True}, headers=ADMIN)  # checks run again on approve
    r = user.post(f"/api/approvals/{a3['id']}/approve").json()
    assert r["error"]["code"] == "kill_switch"
    assert user.get("/api/approvals?status=failed").json()[0]["id"] == a3["id"]
    env.client.post("/api/admin/kill-switch", json={"on": False}, headers=ADMIN)
    env.advance(minutes=31)
    r = user.post(f"/api/approvals/{a4['id']}/approve").json()
    assert r["error"] == {"code": "expired", "message": "This suggestion expired, so nothing was traded."}
    assert user.get("/api/approvals?status=expired").json()[0]["id"] == a4["id"]
    assert trade(env, user, mode="approve", source_id="rb-1", decision_key="d5").status == "pending"
    env.advance(minutes=31)
    scheduler.run_job("approval_expiry", env.clock.now())
    assert pending(user) == [] and kinds(user)[0] == "approval_expired"
    assert user.get("/api/inbox").json()[0]["kind"] == "approval_expired"
    assert env.device_client().post(f"/api/approvals/{a1['id']}/approve").status_code == 404


def test_pause_everything_cancels_revokes_and_blocks_automatic_trades(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant")
    trade(env, user, mode="approve")
    me = user.post("/api/me/pause").json()
    assert me["pause"]["reason"] == "user" and pending(user) == []
    assert user.get("/api/permission").json()["status"] == "revoked"
    assert trade(env, user, mode="auto").code == "paused"
    user.post("/api/me/resume")
    assert trade(env, user, mode="auto").code == "no_permission"  # granted again by hand
    user.post("/api/permission/grant")
    assert trade(env, user, mode="auto").status == "filled"


def test_daily_and_weekly_loss_limits_pause_once_per_period(env: Env, user: TestClient) -> None:
    user.put("/api/me/limits", json={"dailyLossLimitPct": 5, "weeklyLossLimitPct": 15})
    for _ in range(2):
        user.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 2500})
    scheduler.run_job("loss_limits", env.clock.now())
    assert user.get("/api/me").json()["pause"]["paused"] is False
    env.set_price("BTC", 30_000)  # the account falls about 20%
    scheduler.run_job("loss_limits", env.clock.now())
    p = user.get("/api/me").json()["pause"]
    assert p["paused"] is True and p["reason"] == "daily_loss_limit"
    assert "fell 20.1% today" in user.get("/api/activity").json()[0]["detail"]
    assert user.get("/api/account").json()["free"]["qty"]["BTC"] > 0  # nothing was sold
    user.post("/api/me/resume")
    scheduler.run_job("loss_limits", env.clock.now())  # daily already hit today; the weekly one is next
    assert user.get("/api/me").json()["pause"]["reason"] == "weekly_loss_limit"
    user.post("/api/me/resume")
    scheduler.run_job("value_snapshots", env.clock.now())
    scheduler.run_job("loss_limits", env.clock.now())
    assert user.get("/api/me").json()["pause"]["paused"] is False
    env.advance(days=7)
    scheduler.run_job("loss_limits", env.clock.now())  # a new day and week, no new fall
    assert user.get("/api/me").json()["pause"]["paused"] is False
    with env.session() as s:
        assert [m.kind for m in s.scalars(select(InboxMessage))] == ["paused", "paused"]


def test_permission_reminder_and_expiry(env: Env, user: TestClient) -> None:
    p = user.post("/api/permission/grant").json()
    assert p["expiresAt"] == "2027-02-28T12:00:00Z"
    env.advance(days=83, minutes=1)
    for _ in range(2):
        scheduler.run_job("permission_expiry", env.clock.now())
    inbox = user.get("/api/inbox").json()
    assert [m["kind"] for m in inbox] == ["permission_expiring"] and "6 days" in inbox[0]["title"]
    env.advance(days=7)
    assert user.get("/api/permission").json()["status"] == "expired"  # shown as expired before the job runs
    assert trade(env, user, mode="auto").code == "no_permission"
    scheduler.run_job("permission_expiry", env.clock.now())
    assert kinds(user)[0] == "permission_expired" and user.get("/api/inbox").json()[0]["kind"] == "permission_expired"


def test_monthly_loss_limit_counts_from_the_1st_and_can_be_turned_off(env: Env, user: TestClient) -> None:
    lim = user.put("/api/me/limits", json={"monthlyLossLimitPct": 15}).json()["limits"]
    assert (lim["dailyLossLimitPct"], lim["weeklyLossLimitPct"], lim["monthlyLossLimitPct"]) == (None, None, 15)
    for _ in range(2):
        user.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 2500})
    env.set_price("BTC", 30_000)  # the account falls about 20%
    scheduler.run_job("loss_limits", env.clock.now())
    assert user.get("/api/me").json()["pause"]["reason"] == "monthly_loss_limit"
    assert "this month, past your monthly loss limit of 15%" in user.get("/api/activity").json()[0]["detail"]
    user.post("/api/me/resume")
    scheduler.run_job("loss_limits", env.clock.now())  # once a month
    assert user.get("/api/me").json()["pause"]["paused"] is False
    scheduler.run_job("value_snapshots", env.clock.now())
    env.advance(days=32)
    scheduler.run_job("loss_limits", env.clock.now())  # a new month starts from its own value
    assert user.get("/api/me").json()["pause"]["paused"] is False
    off = user.put("/api/me/limits", json={"monthlyLossLimitPct": None}).json()["limits"]
    assert off["monthlyLossLimitPct"] is None
    assert user.put("/api/me/limits", json={"monthlyLossLimitPct": 96}).json()["error"]["code"] == "bad_limit"
