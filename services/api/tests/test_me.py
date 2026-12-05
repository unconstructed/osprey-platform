from datetime import timedelta

from conftest import Env, save_fixture
from fastapi.testclient import TestClient

from osprey_api.models import Permission
from osprey_api.trading.intent import TradeIntent
from osprey_api.trading.router import submit


def test_me_defaults(user: TestClient) -> None:
    me = user.get("/api/me").json()
    assert me["kind"] == "device" and me["riskLevel"] == "steady" and me["devTools"] is True
    assert me["limits"] == {"maxPerTradeUsd": None, "maxPerDayUsd": None, "slippagePct": 2,  # no limits at first
                            "dailyLossLimitPct": None, "weeklyLossLimitPct": None}
    assert me["pause"] == {"paused": False, "reason": None, "since": None}
    save_fixture("me", me)


def test_raising_the_risk_level_needs_a_confirm(user: TestClient) -> None:
    r = user.put("/api/me/risk-level", json={"level": "bold"})
    assert r.status_code == 400 and r.json()["error"]["code"] == "confirm_needed"
    assert user.put("/api/me/risk-level", json={"level": "bold", "confirmAbove": True}).json()["riskLevel"] == "bold"
    assert user.put("/api/me/risk-level", json={"level": "cash-first"}).json()["riskLevel"] == "cash-first"
    assert user.put("/api/me/risk-level", json={"level": "yolo"}).status_code == 400
    assert [a["kind"] for a in user.get("/api/activity").json()] == ["level_changed", "level_changed"]


def test_limits(user: TestClient) -> None:
    me = user.put("/api/me/limits", json={"maxPerTradeUsd": 500, "dailyLossLimitPct": 5}).json()
    assert me["limits"]["maxPerTradeUsd"] == 500 and me["limits"]["dailyLossLimitPct"] == 5
    assert user.put("/api/me/limits", json={"dailyLossLimitPct": None}).json()["limits"]["dailyLossLimitPct"] is None
    # any typed value from 0.5 to 95 (owner, 2026-12-05), kept to one decimal
    assert user.put("/api/me/limits", json={"weeklyLossLimitPct": 7.25}).json()["limits"]["weeklyLossLimitPct"] == 7.2
    for bad in (0, 0.4, 96, -5):
        assert user.put("/api/me/limits", json={"weeklyLossLimitPct": bad}).json()["error"]["code"] == "bad_limit"
    assert user.put("/api/me/limits", json={"maxPerTradeUsd": 20_000}).status_code == 200  # no daily limit set
    assert user.put("/api/me/limits", json={"maxPerDayUsd": 1000}).status_code == 400  # under the per-trade limit
    assert user.put("/api/me/limits", json={"maxPerTradeUsd": 500, "maxPerDayUsd": 1000}).status_code == 200
    assert user.put("/api/me/limits", json={"maxPerTradeUsd": 2000}).status_code == 400  # above the daily max
    assert user.put("/api/me/limits", json={"maxPerTradeUsd": 0.5}).status_code == 422
    assert user.put("/api/me/limits", json={"slippagePct": 50}).status_code == 422
    assert user.put("/api/me/limits", json={"slippagePct": None}).status_code == 400
    assert user.get("/api/activity").json()[0]["kind"] == "limits_changed"


def test_a_limit_can_be_removed_again(user: TestClient) -> None:
    lim = user.put("/api/me/limits", json={"maxPerTradeUsd": 500, "maxPerDayUsd": 1000}).json()["limits"]
    assert (lim["maxPerTradeUsd"], lim["maxPerDayUsd"]) == (500, 1000)
    lim = user.put("/api/me/limits", json={"maxPerTradeUsd": None}).json()["limits"]
    assert (lim["maxPerTradeUsd"], lim["maxPerDayUsd"]) == (None, 1000)
    lim = user.put("/api/me/limits", json={"maxPerDayUsd": None}).json()["limits"]
    assert (lim["maxPerTradeUsd"], lim["maxPerDayUsd"]) == (None, None)
    assert user.get("/api/activity").json()[0]["detail"] == "No limit per day."


def test_pause_cancels_approvals_and_revokes_permission(env: Env, user: TestClient) -> None:
    me = user.get("/api/me").json()
    now = env.clock.now()
    with env.session() as s:
        s.add(Permission(user_key=me["userKey"], status="active", allowed_coins=["BTC", "ETH"],
                         max_per_trade_cents=100_000, max_per_day_cents=500_000, granted_at=now,
                         expires_at=now + timedelta(days=90)))
        s.commit()
        submit(s, TradeIntent(account_id=me["accountId"], pool="free", coin="BTC", side="buy", usd_cents=1_000,
                              source="rule", source_id="rule-1", decision_key="d1", mode="approve", why="Dip."), now)
    me = user.post("/api/me/pause").json()
    assert me["pause"]["paused"] is True and me["pause"]["reason"] == "user"
    with env.session() as s:
        perm = s.get(Permission, me["userKey"])
        assert perm is not None and perm.status == "revoked"
    kinds = [a["kind"] for a in user.get("/api/activity").json()]
    assert kinds[:2] == ["paused", "permission_revoked"]
    assert "1 waiting trade was cancelled" in user.get("/api/activity").json()[0]["detail"]
    assert user.get("/api/inbox").json()[0]["kind"] == "paused"
    me = user.post("/api/me/resume").json()
    assert me["pause"]["paused"] is False and user.get("/api/activity").json()[0]["kind"] == "resumed"


def test_inbox_read(env: Env, user: TestClient) -> None:
    user.post("/api/me/pause")
    msgs = user.get("/api/inbox").json()
    assert msgs[0]["read"] is False
    assert user.post(f"/api/inbox/{msgs[0]['id']}/read").json()[0]["read"] is True
    assert all(m["read"] for m in user.post("/api/inbox/read-all").json())
    assert user.post("/api/inbox/nope/read").status_code == 404
    save_fixture("inbox", user.get("/api/inbox").json())
