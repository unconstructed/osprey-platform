"""End to end, in process: the engine's HTTP calls reaching Auto and Approve subscribers, the free-pool tools on the
scheduler, the customer controls, and the pretend bank with the tax export. Fixed clock and prices, no network."""

import uuid
from datetime import timedelta
from typing import Any

import pytest
from conftest import ADMIN_TOKEN, ENGINE_TOKEN, Env
from fastapi.testclient import TestClient

from osprey_api import scheduler
from osprey_api.prices import Candle

ENGINE = {"Authorization": f"Bearer {ENGINE_TOKEN}"}
ADMIN = {"Authorization": f"Bearer {ADMIN_TOKEN}"}


def ok(r: Any) -> Any:
    assert r.status_code == 200, r.text
    return r.json()


def signal(env: Env, coin: str, share: float, price: float, sid: str | None = None) -> dict[str, Any]:
    now = env.clock.now()
    return {"id": sid or str(uuid.uuid4()), "strategy": "steady-mix", "coin": coin,
            "direction": "buy" if share > 0 else "sell", "targetShare": share, "reason": f"{coin} drifted (test)",
            "priceAtDecision": price, "createdAt": now.isoformat(),
            "expiresAt": (now + timedelta(minutes=15)).isoformat()}


def model_account(env: Env) -> None:
    """The engine's status call: subscribers on default settings start from these targets."""
    ok(env.client.post("/api/internal/model-accounts/steady-mix", headers=ENGINE, json={
        "startedAt": env.clock.now().isoformat(), "startUsd": 10000, "valueUsd": 10000, "maxDrawdownPct": 0,
        "targets": {"BTC": 0.24, "ETH": 0.16}, "at": env.clock.now().isoformat()}))


def kinds(c: TestClient) -> list[str]:
    return [a["kind"] for a in ok(c.get("/api/activity?limit=200"))]


def fills(c: TestClient) -> list[dict[str, Any]]:
    return [a["fill"] for a in ok(c.get("/api/activity?limit=200")) if a["kind"] == "trade"]


def sleeve(c: TestClient, sub_id: str) -> dict[str, Any]:
    out: dict[str, Any] = next(s for s in ok(c.get("/api/account"))["sleeves"] if s["subscriptionId"] == sub_id)
    return out


def test_engine_signals_reach_auto_and_approve_subscribers(env: Env) -> None:
    auto, appr = env.device_client(), env.device_client()
    model_account(env)
    ok(auto.post("/api/permission/grant", json={}))
    a = ok(auto.post("/api/subscriptions", json={"strategy": "steady-mix", "allocationUsd": 2000, "mode": "auto"}))
    s = sleeve(auto, a["id"])  # starting position from the engine's targets: about $480 BTC, $320 ETH
    assert s["qty"]["BTC"] * 50000 == pytest.approx(0.24 * 2000, abs=2)
    assert s["qty"]["ETH"] * 2000 == pytest.approx(0.16 * 2000, abs=2)
    assert [m["title"][:22] for m in ok(auto.get("/api/inbox"))][:2] == ["Auto-trade bought $319"] + [
        "Auto-trade bought $480"]
    p = ok(appr.post("/api/subscriptions", json={"strategy": "steady-mix", "allocationUsd": 1000, "mode": "approve"}))
    waiting = ok(appr.get("/api/approvals?status=pending"))
    assert sorted((w["coin"], w["usd"], w["source"]) for w in waiting) == [("BTC", 240.0, "strategy"),
                                                                           ("ETH", 160.0, "strategy")]
    eth = next(w for w in waiting if w["coin"] == "ETH")
    btc = next(w for w in waiting if w["coin"] == "BTC")
    assert ok(appr.post(f"/api/approvals/{btc['id']}/approve"))["fill"]["subscriptionId"] == p["id"]
    assert ok(appr.post(f"/api/approvals/{eth['id']}/skip"))["approval"]["status"] == "skipped"

    sig = signal(env, "BTC", 0.30, 50000)  # the engine's next decision; a retry must not trade twice
    assert ok(env.client.post("/api/internal/signals", headers=ENGINE, json={"signals": [sig]})) == {
        "accepted": 1, "duplicates": 0}
    assert ok(env.client.post("/api/internal/signals", headers=ENGINE, json={"signals": [sig]}))["duplicates"] == 1
    assert sleeve(auto, a["id"])["qty"]["BTC"] * 50000 == pytest.approx(0.3 * 1997.6, abs=1.5)
    assert len([f for f in fills(auto) if f["source"] == "strategy"]) == 3
    assert [w["coin"] for w in ok(appr.get("/api/approvals?status=pending"))] == ["BTC"]
    assert env.client.post("/api/internal/signals", json={"signals": [sig]}).status_code == 401

    ok(env.client.post("/api/admin/kill-switch", headers=ADMIN, json={"on": True}))
    ok(env.client.post("/api/internal/signals", headers=ENGINE, json={"signals": [signal(env, "ETH", 0.3, 2000)]}))
    assert kinds(auto)[0] == "blocked"
    ok(env.client.post("/api/admin/kill-switch", headers=ADMIN, json={"on": False}))

    env.set_price("BTC", 50500)  # price moved 1% since the decision: within the 2% slippage limit
    ok(env.client.post("/api/internal/signals", headers=ENGINE, json={"signals": [signal(env, "BTC", 0.2, 50000)]}))
    assert fills(auto)[0]["side"] == "sell"
    env.set_price("BTC", 52000)  # 4% away from the decision: dropped
    ok(env.client.post("/api/internal/signals", headers=ENGINE, json={"signals": [signal(env, "BTC", 0.1, 50000)]}))
    assert kinds(auto)[0] == "dropped"

    before, held = ok(auto.get("/api/account")), sleeve(auto, a["id"])
    n = len(fills(auto))
    assert ok(auto.delete(f"/api/subscriptions/{a['id']}")) == {"ok": True}
    after = ok(auto.get("/api/account"))
    assert after["sleeves"] == [] and len(fills(auto)) == n  # the sleeve came back, nothing was sold
    assert after["free"]["cash"] == pytest.approx(before["free"]["cash"] + held["cash"], abs=0.01)
    for coin in ("BTC", "ETH"):
        assert after["free"]["qty"][coin] == pytest.approx(held["qty"][coin], abs=1e-12)
    assert {"subscription_started", "subscription_stopped", "trade", "blocked", "dropped"} <= set(kinds(auto))
    assert {"approval_created", "approval_approved", "approval_skipped"} <= set(kinds(appr))


def test_free_pool_tools_run_on_the_scheduler(env: Env, user: TestClient) -> None:
    ok(user.post("/api/permission/grant", json={}))
    rb = ok(user.post("/api/recurring", json={"coin": "BTC", "usd": 25, "every": "hour", "mode": "auto"}))
    assert rb["nextRunAt"] == "2026-11-30T13:00:00Z"
    env.advance(hours=1)
    scheduler.run_job("recurring_buys", env.clock.now())
    f = fills(user)[0]
    assert (f["source"], f["coin"], f["usd"]) == ("recurring", "BTC", 25.0)
    assert f["why"] == "Your recurring buy: $25 of BTC every hour"

    t = int((env.clock.now() - timedelta(hours=1)).timestamp()) // 300 * 300
    env.prices.add_candles("ETH", [Candle(t, 2000, 2000, 2000, 2000)])
    drop = ok(user.post("/api/rules", json={"template": "price_drop", "mode": "auto", "params": {
        "coin": "ETH", "usd": 100, "dropPct": 5, "windowHours": 6, "maxRunsPer30d": 2, "stopLossPct": 3}}))
    dip = ok(user.post("/api/rules", json={"template": "buy_the_dip", "mode": "approve", "params": {
        "coin": "ETH", "dropPct": 5, "lookbackDays": 1, "buyPctOfCash": 10, "furtherDropPct": 5, "maxPctOfCash": 20,
        "stopLossPct": 30}}))
    env.advance(minutes=1)
    env.set_price("ETH", 1880)  # 6% below the high
    scheduler.run_job("rules", env.clock.now())
    f = fills(user)[0]
    assert (f["source"], f["ruleId"], f["side"], f["usd"]) == ("rule", drop["id"], "buy", 100.0)
    [w] = ok(user.get("/api/approvals?status=pending"))
    assert (w["source"], w["ruleId"], w["coin"]) == ("rule", dip["id"], "ETH")
    assert ok(user.post(f"/api/approvals/{w['id']}/approve"))["fill"]["ruleId"] == dip["id"]
    env.advance(minutes=1)
    scheduler.run_job("rules", env.clock.now())  # an approved buy's lot opens on the rule's next check
    lots = {r["id"]: [lot["coin"] for lot in r["lots"]] for r in ok(user.get("/api/rules"))}
    assert lots == {drop["id"]: ["ETH"], dip["id"]: ["ETH"]}
    env.advance(minutes=1)
    env.set_price("ETH", 1820)  # 3.2% below the price-drop rule's buy: its stop-loss sells its own lot only
    scheduler.run_job("rules", env.clock.now())
    f = fills(user)[0]
    assert (f["ruleId"], f["side"]) == (drop["id"], "sell")
    assert f["qty"] * 1820 == pytest.approx((100 - 0.3) / 1880 * 1820, abs=0.01)  # the lot, to the cent

    ok(user.put("/api/hold-mix", json={"enabled": True, "cryptoSharePct": 40, "btcSplitPct": 50, "mode": "auto"}))
    env.advance(minutes=5)
    scheduler.run_job("hold_mix", env.clock.now())
    prev = ok(user.post("/api/hold-mix/preview", json={"cryptoSharePct": 40, "btcSplitPct": 50}))
    assert prev["current"]["BTC"] == pytest.approx(20, abs=0.2) and prev["current"]["ETH"] == pytest.approx(20, abs=0.2)
    assert prev["outsideBand"] is False and all(t["usd"] < 10 for t in prev["trades"])  # only fee drift left
    assert {f["source"] for f in fills(user)[:2]} == {"hold_mix"}
    assert ok(user.get("/api/hold-mix"))["lastRebalanceAt"] == env.clock.now().isoformat().replace("+00:00", "Z")


def test_controls_stop_automatic_trading(env: Env, user: TestClient) -> None:
    model_account(env)
    ok(user.post("/api/permission/grant", json={}))
    ok(user.post("/api/subscriptions", json={"strategy": "steady-mix", "allocationUsd": 1000, "mode": "approve"}))
    ok(user.post("/api/recurring", json={"coin": "BTC", "usd": 25, "every": "hour", "mode": "auto"}))
    assert len(ok(user.get("/api/approvals?status=pending"))) == 2
    me = ok(user.post("/api/me/pause"))
    assert me["pause"]["paused"] is True and me["pause"]["reason"] == "user"
    assert ok(user.get("/api/approvals?status=pending")) == []
    assert ok(user.get("/api/permission"))["status"] == "revoked"
    env.advance(hours=1)
    scheduler.run_job("recurring_buys", env.clock.now())
    assert [f["source"] for f in fills(user)] == []
    ok(user.post("/api/trades", json={"coin": "ETH", "side": "buy", "usd": 20}))  # hand trades still work

    ok(user.post("/api/me/resume"))
    env.advance(hours=1)
    scheduler.run_job("recurring_buys", env.clock.now())  # resumed, but the permission must be granted again
    assert kinds(user)[0] == "blocked"
    assert "permission" in ok(user.get("/api/inbox"))[0]["body"].lower()
    ok(user.post("/api/permission/grant", json={}))
    env.advance(hours=1)
    scheduler.run_job("recurring_buys", env.clock.now())
    assert fills(user)[0]["source"] == "recurring"
    ok(user.post("/api/permission/revoke"))
    assert ok(user.get("/api/permission"))["status"] == "revoked"

    ok(user.put("/api/me/limits", json={"dailyLossLimitPct": 2}))
    ok(user.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 2500}))
    env.set_price("BTC", 40000)  # about $520 lost today, over 2% of the account
    scheduler.run_job("loss_limits", env.clock.now())
    me = ok(user.get("/api/me"))
    assert me["pause"]["paused"] is True and me["pause"]["reason"] == "daily_loss_limit"
    assert "paused" in kinds(user) and fills(user)[0]["side"] == "buy"  # nothing was sold


def test_bank_and_tax_export(env: Env, user: TestClient) -> None:
    assert user.post("/api/bank/deposit", json={"usd": 100}).status_code == 400  # no bank linked yet
    ok(user.post("/api/bank/link", json={"name": "Pretend Bank", "last4": "4321"}))
    bank = ok(user.post("/api/bank/deposit", json={"usd": 500}))
    assert bank["transfers"][0]["status"] == "pending"
    assert ok(user.get("/api/account"))["free"]["cash"] == 10000
    env.advance(seconds=21)
    scheduler.run_job("bank_transfers", env.clock.now())
    assert ok(user.get("/api/account"))["free"]["cash"] == 10500
    ok(user.post("/api/bank/withdraw", json={"usd": 200}))
    acc = ok(user.get("/api/account"))
    assert (acc["free"]["cash"], acc["pendingCashOutUsd"]) == (10300, 200)
    ok(user.post("/api/bank/card", json={"usd": 50}))
    assert user.post("/api/bank/withdraw", json={"usd": 20000}).status_code == 400
    bank = ok(user.post("/api/dev/finish-transfers"))
    assert {t["status"] for t in bank["transfers"]} == {"completed"}
    assert ok(user.get("/api/account"))["pendingCashOutUsd"] == 0
    assert {"cash_in", "cash_out"} <= set(kinds(user))

    ok(user.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 1000}))
    env.set_price("BTC", 60000)
    ok(user.post("/api/trades", json={"coin": "BTC", "side": "sell", "usd": 600}))
    lines = user.get("/api/tax-export.csv").text.splitlines()
    assert "Pretend money" in lines[0]
    sell = next(line.split(",") for line in lines if ",BTC,sell," in line)
    header = lines[1].split(",")
    row = dict(zip(header, sell, strict=False))
    assert float(row["gross_usd"]) == 600 and float(row["cost_basis_usd"]) == pytest.approx(501.5, abs=0.01)
    assert float(row["gain_usd"]) == pytest.approx(600 - 1.8 - 501.5, abs=0.01)  # the buy's fee is in the basis
