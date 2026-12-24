"""Fixes found running the whole app end to end (web build served by the API, the steady-mix engine posting)."""

from dataclasses import replace
from datetime import datetime
from decimal import Decimal
from pathlib import Path

from conftest import Env
from fastapi.testclient import TestClient
from test_review_fixes import ok, pending, subscribe
from test_trading_subscriptions import model_account

from osprey_api.config import get_settings
from osprey_api.main import create_app


def test_limits_changes_read_as_plain_words_in_activity(user: TestClient) -> None:
    ok(user.put("/api/me/limits", json={"maxPerTradeUsd": 3000, "maxPerDayUsd": 12_000.5}))
    assert ok(user.get("/api/activity"))[0]["detail"] == "Most per trade $3,000, most per day $12,000.50."
    ok(user.put("/api/me/limits", json={"maxPerTradeUsd": None, "maxPerDayUsd": None}))
    assert ok(user.get("/api/activity"))[0]["detail"] == "No limit per trade, no limit per day."
    ok(user.put("/api/me/limits", json={"dailyLossLimitPct": 5, "weeklyLossLimitPct": None, "slippagePct": 0.5}))
    assert ok(user.get("/api/activity"))[0]["detail"] == "Slippage 0.5%, daily loss limit 5%, weekly loss limit off."


def test_an_approval_no_longer_needed_keeps_its_amount_in_activity_and_inbox(env: Env, user: TestClient) -> None:
    model_account(env, "steady-mix", {"BTC": 0.24, "ETH": 0.16})
    sub = subscribe(user, strategy="steady-mix", allocationUsd=2000, mode="approve")
    ok(user.post(f"/api/approvals/{next(a for a in pending(user) if a['coin'] == 'BTC')['id']}/approve"))  # 24% BTC
    # The strategy asks for 30% BTC; before it is approved, BTC rises 40%, which takes the sleeve past 30% by itself.
    ok(user.post("/api/dev/test-signal", json={"strategy": "steady-mix", "coin": "BTC", "targetShare": 0.3}))
    more = next(a for a in pending(user) if a["coin"] == "BTC")
    env.set_price("BTC", str(env.feed.prices["BTC"] * Decimal("1.4")))
    r = user.post(f"/api/approvals/{more['id']}/approve")
    assert r.status_code == 400 and r.json()["error"]["code"] == "not_needed"
    assert next(a for a in ok(user.get("/api/approvals")) if a["id"] == more["id"])["subscriptionId"] == sub["id"]
    entry = ok(user.get("/api/activity"))[0]
    assert entry["title"] == f"Not traded: buy ${more['usd']:,.2f} of BTC"
    assert entry["amountUsd"] == more["usd"]
    assert ok(user.get("/api/inbox"))[0]["body"].startswith(f"Buy ${more['usd']:,.2f} of BTC: ")


def test_the_web_apps_pages_are_not_cached_but_its_scripts_are(tmp_path: Path, env: Env) -> None:
    web = tmp_path / "web"
    (web / "_expo").mkdir(parents=True)
    (web / "index.html").write_text("<!doctype html><title>Osprey</title>")
    (web / "_expo" / "index-abc123.js").write_text("console.log(1)")
    client = TestClient(create_app(replace(get_settings(), web_dist=str(web)), env.clock, env.feed))
    page = client.get("/")
    assert page.status_code == 200 and page.headers["cache-control"] == "no-cache"
    script = client.get("/_expo/index-abc123.js")
    assert script.status_code == 200 and "cache-control" not in script.headers
    assert client.get("/api/health").json()["ok"] is True


def test_the_permission_entry_gives_its_end_as_a_plain_date(env: Env, user: TestClient) -> None:
    ok(user.post("/api/permission/grant", json={}))
    expires = ok(user.get("/api/permission"))["expiresAt"]
    day = datetime.fromisoformat(expires)
    assert ok(user.get("/api/activity"))[0]["detail"].endswith(f"Ends on {day.day} {day:%b %Y}. Paper money only.")
