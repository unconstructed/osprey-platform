"""Fixes from the app audit: texts that read as past events, approvals' inbox messages, cut-down buys that say why,
permission caps, and the account's day base and traded-today total."""

from conftest import Env
from fastapi.testclient import TestClient
from test_review_fixes import ok, pending
from test_trading_risk import me, trade


def test_a_buy_cut_down_by_the_levels_cash_rule_says_by_how_much_and_why(env: Env, user: TestClient) -> None:
    sub = ok(user.post("/api/subscriptions", json={"strategy": "steady-mix", "allocationUsd": 9000, "mode": "approve"}))
    leg = {"pool": sub["id"], "source": "strategy", "source_id": sub["id"]}  # levels apply in a strategy's pot
    for coin in ("BTC", "ETH"):
        assert trade(env, user, coin=coin, usd_cents=350_000, **leg).status == "filled"
    r = trade(env, user, coin="ETH", usd_cents=50_000, mode="approve", source_name="Steady mix",
              why="Steady mix: $500 of ETH", **leg)
    assert r.status == "pending" and r.approval is not None
    a = pending(user)[0]
    assert a["usd"] < 500
    assert a["why"] == (f"Steady mix: $500 of ETH Cut from $500.00 to ${a['usd']:,.2f} to keep at "
                        "least 20% cash (the Steady level's limit).")


def test_an_approvals_inbox_message_stops_saying_it_waits_once_decided(env: Env, user: TestClient) -> None:
    for n in (2, 3):
        trade(env, user, mode="approve", source_name="Recurring buy", source_id=f"rb-{n}", decision_key="d",
              usd_cents=n * 10_000)
    inbox = ok(user.get("/api/inbox"))
    assert [(m["kind"], m["read"]) for m in inbox] == [("approval_waiting", False)] * 2
    entry = ok(user.get("/api/activity"))[0]
    assert entry["title"] == "Asked for your OK: buy $300.00 of BTC"
    assert entry["detail"] == "From Recurring buy. It could be approved for 30 minutes."
    by_usd = {a["usd"]: a for a in pending(user)}
    ok(user.post(f"/api/approvals/{by_usd[300]['id']}/skip"))
    ok(user.post(f"/api/approvals/{by_usd[200]['id']}/approve"))
    inbox = ok(user.get("/api/inbox"))
    assert sorted((m["kind"], m["read"], m["title"]) for m in inbox) == [
        ("approval_handled", True, "This trade wasn't made (skipped or cancelled)"),
        ("approval_handled", True, "You approved this trade"),
    ]
    trade(env, user, mode="approve", source_name="Recurring buy", source_id="rb-4", decision_key="d")
    ok(user.post("/api/me/pause"))  # cancels it
    assert all(m["read"] for m in ok(user.get("/api/inbox")) if m["kind"].startswith("approval"))


def test_the_permissions_caps_are_never_above_your_own_limits(user: TestClient) -> None:
    p = ok(user.post("/api/permission/grant", json={"maxPerTradeUsd": 5000, "maxPerDayUsd": 20_000}))
    assert (p["maxPerTradeUsd"], p["maxPerDayUsd"]) == (5000, 20_000)  # no limits of your own
    ok(user.put("/api/me/limits", json={"maxPerTradeUsd": 3000, "maxPerDayUsd": 10_000}))
    p = ok(user.post("/api/permission/grant", json={"maxPerTradeUsd": 5000, "maxPerDayUsd": 20_000}))
    assert (p["maxPerTradeUsd"], p["maxPerDayUsd"]) == (3000, 10_000)
    p = ok(user.post("/api/permission/grant", json={"maxPerTradeUsd": 1000, "maxPerDayUsd": 2000}))
    assert (p["maxPerTradeUsd"], p["maxPerDayUsd"]) == (1000, 2000)


def test_resuming_a_recurring_buy_is_logged_as_resumed(user: TestClient) -> None:
    rb = ok(user.post("/api/recurring", json={"coin": "BTC", "usd": 25, "every": "hour", "mode": "approve"}))
    ok(user.patch(f"/api/recurring/{rb['id']}", json={"status": "paused"}))
    ok(user.patch(f"/api/recurring/{rb['id']}", json={"status": "active"}))
    ok(user.patch(f"/api/recurring/{rb['id']}", json={"usd": 30}))
    titles = [e["title"] for e in ok(user.get("/api/activity"))[:3]]
    assert titles == ["Recurring buy changed: $30 of BTC every hour", "Recurring buy resumed: $25 of BTC every hour",
                      "Recurring buy paused: $25 of BTC every hour"]


def test_a_cash_out_entry_doesnt_promise_it_arrives_later(user: TestClient) -> None:
    ok(user.post("/api/bank/link", json={"name": "Pretend Bank", "last4": "1234"}))
    ok(user.post("/api/bank/withdraw", json={"usd": 250}))
    detail = ok(user.get("/api/activity"))[0]["detail"]
    assert detail.startswith("To Pretend Bank ••1234 (pretend). Taken from your free cash at once;")
    assert "Arrives" not in detail


def test_the_account_gives_the_days_base_without_todays_cash_and_whats_traded_today(user: TestClient) -> None:
    acc = ok(user.get("/api/account"))
    assert (acc["dayStartUsd"], acc["tradedTodayUsd"]) == (10_000, 0)
    ok(user.post("/api/bank/card", json={"usd": 5000}))
    ok(user.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 100}))
    acc = ok(user.get("/api/account"))
    assert (acc["dayStartUsd"], acc["tradedTodayUsd"]) == (10_000, 100)
    assert acc["dayChangeUsd"] == -0.3  # the fee; the $5,000 added isn't a gain
    assert me(user)["limits"]["maxPerDayUsd"] is None  # no daily limit unless you set one
