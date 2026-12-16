from decimal import Decimal

from conftest import Env, save_fixture
from fastapi.testclient import TestClient
from sqlalchemy import select

from osprey_api import accounts, scheduler
from osprey_api.models import Approval, InboxMessage, LedgerEntry, Subscription, ValueSnapshot
from osprey_api.trading.execute import traded_today_cents
from osprey_api.trading.intent import TradeIntent
from osprey_api.trading.router import submit


def _account_id(user: TestClient) -> str:
    return str(user.get("/api/me").json()["accountId"])


def test_hand_buy_and_sell(env: Env, user: TestClient) -> None:
    r = user.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 100})
    assert r.status_code == 200, r.text
    fill, acc = r.json()["fill"], r.json()["account"]
    assert fill["fee"] == 0.3 and fill["usd"] == 100 and fill["price"] == 50_000 and fill["source"] == "manual"
    assert acc["free"]["cash"] == 9900 and acc["free"]["qty"]["BTC"] == 0.001994
    assert acc["totalValueUsd"] == 9999.7 and acc["pnlUsd"] == -0.3
    env.set_price("BTC", 60_000)
    r = user.post("/api/trades", json={"coin": "BTC", "side": "sell", "usd": 119.64})  # all of it
    assert r.status_code == 200, r.text
    assert "BTC" not in r.json()["account"]["free"]["qty"]
    save_fixture("trade", r.json())
    acts = user.get("/api/activity").json()
    assert [a["kind"] for a in acts] == ["trade", "trade"]
    assert acts[0]["fill"]["side"] == "sell" and acts[0]["why"] == "Sold by hand."
    save_fixture("activity", acts)


def test_refused_trades_say_why_and_are_ledgered(env: Env, user: TestClient) -> None:  # no limits: cash refuses
    r = user.post("/api/trades", json={"coin": "ETH", "side": "buy", "usd": 20_000})
    assert r.status_code == 400 and r.json() == {"error": {"code": "not_enough_cash", "message": "Not enough cash."}}
    assert user.post("/api/trades", json={"coin": "USDC", "side": "buy", "usd": 5}).status_code == 400
    assert user.post("/api/trades", json={"coin": "ETH", "side": "buy", "usd": 0.5}).status_code == 400
    env.clock.advance(seconds=91)  # prices now stale
    r = user.post("/api/trades", json={"coin": "ETH", "side": "buy", "usd": 10})
    assert r.json()["error"]["message"] == "Live prices are offline, so nothing was traded."
    assert [a["kind"] for a in user.get("/api/activity").json()] == ["blocked", "blocked"]


def test_signal_trades_are_idempotent_and_auto_writes_inbox(env: Env, user: TestClient) -> None:
    acc_id = _account_id(user)
    user.post("/api/permission/grant")  # Auto needs the auto-trading permission
    intent = TradeIntent(account_id=acc_id, pool="free", coin="ETH", side="buy", usd_cents=50_000,
                         source="dev", mode="auto", why="Test signal.", signal_id="sig-1",
                         price_at_decision=Decimal(2000))
    with env.session() as s:
        first = submit(s, intent, env.clock.now())
        again = submit(s, intent, env.clock.now())
        assert first.status == "filled" and not first.duplicate
        assert again.duplicate and again.fill is not None and first.fill is not None
        assert again.fill.id == first.fill.id
        assert len(s.scalars(select(LedgerEntry).where(LedgerEntry.kind == "trade")).all()) == 1
        assert s.scalars(select(InboxMessage)).one().kind == "auto_fill"
        assert traded_today_cents(s, first.fill.user_key, env.clock.now()) == 50_000
        assert traded_today_cents(s, first.fill.user_key, env.clock.now(), mode="now") == 0
        assert s.scalars(select(ValueSnapshot)).one().value_cents == 1_000_000 - 150


def test_approve_mode_creates_a_pending_approval(env: Env, user: TestClient) -> None:
    acc_id = _account_id(user)
    with env.session() as s:
        r = submit(s, TradeIntent(account_id=acc_id, pool="free", coin="BTC", side="buy", usd_cents=2_500,
                                  source="recurring", source_id="rb-1", decision_key="2026-11-30", mode="approve",
                                  why="Your recurring buy: $25 of BTC every day.", source_name="Recurring buy"),
                   env.clock.now())
        assert r.status == "pending" and r.approval is not None
        a = s.get(Approval, r.approval.id)
        assert a is not None and a.status == "pending"
        assert (a.expires_at - a.created_at).total_seconds() == 1800
        assert accounts.free_pool(s, acc_id).cash_cents == 1_000_000  # nothing moved yet
        assert s.scalars(select(InboxMessage)).one().kind == "approval_waiting"
    assert user.get("/api/activity").json()[0]["kind"] == "approval_created"


def test_sleeves_move_money_without_selling(env: Env, user: TestClient) -> None:
    acc_id = _account_id(user)
    user.post("/api/permission/grant")  # Auto needs the auto-trading permission
    with env.session() as s:
        with accounts.account_lock(acc_id):
            accounts.open_sleeve(s, acc_id, "sub-1", 300_000, env.clock.now())
            s.add(Subscription(id="sub-1", user_key=user.get("/api/me").json()["userKey"], account_id=acc_id,
                               strategy="steady-mix", mode="auto", allocation_cents=300_000, loss_limit_pct=35,
                               created_at=env.clock.now()))
            s.commit()
        r = submit(s, TradeIntent(account_id=acc_id, pool="sub-1", coin="ETH", side="buy", usd_cents=100_000,
                                  source="strategy", source_id="sub-1", mode="auto", why="Starting position."),
                   env.clock.now())
        assert r.status == "filled" and r.fill is not None and r.fill.subscription_id == "sub-1"
        # a hand sell can only sell free-pool coins
        bad = submit(s, TradeIntent(account_id=acc_id, pool="free", coin="ETH", side="sell", usd_cents=1_000,
                                    source="manual", why="Sold by hand."), env.clock.now())
        assert bad.status == "blocked" and bad.code == "not_enough_coin"
        with accounts.account_lock(acc_id):
            accounts.close_sleeve(s, acc_id, "sub-1", env.clock.now())
            s.commit()
        free = accounts.free_pool(s, acc_id)
        assert free.cash_cents == 900_000 and accounts.holdings(s, free.id)["ETH"] == r.fill.qty_e12


def test_account_reset_history_and_snapshots(env: Env, user: TestClient) -> None:
    user.post("/api/trades", json={"coin": "SOL", "side": "buy", "usd": 1000})
    env.advance(minutes=5)
    scheduler.run_job("value_snapshots", env.clock.now())
    env.set_price("SOL", 77)
    hist = user.get("/api/account/history?range=1d").json()
    assert len(hist) == 3 and hist[-1]["v"] > hist[0]["v"]
    acc = user.get("/api/account").json()
    assert acc["dayChangeUsd"] == acc["pnlUsd"] and acc["holdings"][0]["coin"] == "USDC"
    save_fixture("account", acc)
    new = user.post("/api/account/reset").json()
    assert new["id"] != acc["id"] and new["totalValueUsd"] == 10_000 and new["free"]["qty"] == {}
    assert user.get("/api/activity").json()[0]["kind"] == "account_reset"
    assert user.get("/api/account/history?range=all").json() == [{"t": int(env.clock.now().timestamp()),
                                                                  "v": 10_000}]


def test_prices_health_and_risk_levels(env: Env, user: TestClient) -> None:
    p = env.client.get("/api/prices").json()
    assert p["quotes"]["BTC"]["price"] == 50_000 and p["stale"] is False
    save_fixture("prices", p)
    assert env.client.get("/api/health").json()["ok"] is True
    env.clock.advance(seconds=120)
    assert env.client.get("/api/prices").json()["stale"] is True
    levels = env.client.get("/api/risk-levels").json()
    assert [lv["id"] for lv in levels] == ["cash-first", "steady", "balanced", "bold", "explorer"]
    save_fixture("risk-levels", levels)


def test_a_coin_coinbase_stops_listing_can_still_be_sold_paused_and_deleted(env: Env, user: TestClient) -> None:
    assert user.post("/api/trades", json={"coin": "AERO", "side": "buy", "usd": 50}).status_code == 200
    rb = user.post("/api/recurring", json={"coin": "AERO", "usd": 25, "every": "day", "hourUtc": 9}).json()
    rule = user.post("/api/rules", json={"template": "price_drop", "coins": ["AERO", "ETH"], "mode": "auto",
                                         "params": {"usd": 100, "dropPct": 5, "windowHours": 6, "maxRunsPer30d": 2,
                                                    "stopLossPct": 30}}).json()
    del env.feed.prices["AERO"]  # Coinbase no longer lists AERO-USD
    env.prices.refresh_quotes(env.clock.now())
    assert not env.prices.listed("AERO")
    r = user.post("/api/trades", json={"coin": "AERO", "side": "buy", "usd": 10})
    assert r.status_code == 400 and r.json()["error"]["code"] == "unknown_coin"  # never bought
    r = user.post("/api/trades", json={"coin": "AERO", "side": "sell", "usd": 10})  # its last price is still fresh
    assert r.status_code == 200, r.text
    r = user.post("/api/trades", json={"coin": "SOL", "side": "sell", "usd": 10})  # listed, not held: as before
    assert r.status_code == 400 and r.json()["error"]["code"] != "unknown_coin"
    del env.feed.prices["SOL"]
    env.prices.refresh_quotes(env.clock.now())
    r = user.post("/api/trades", json={"coin": "SOL", "side": "sell", "usd": 10})  # unlisted and not held
    assert r.status_code == 400 and r.json()["error"]["code"] == "unknown_coin"
    env.clock.advance(seconds=91)
    r = user.post("/api/trades", json={"coin": "AERO", "side": "sell", "usd": 10, "all": True})
    assert r.status_code == 400 and r.json()["error"] == {
        "code": "no_price", "message": "Coinbase no longer prices AERO, so it can't be sold right now."}
    # A recurring buy and a rule of it can still be paused, changed and deleted.
    paused = user.patch(f"/api/recurring/{rb['id']}", json={"status": "paused"})
    assert paused.status_code == 200 and paused.json()["status"] == "paused"
    resumed = user.patch(f"/api/recurring/{rb['id']}", json={"status": "active"})
    assert resumed.status_code == 400 and resumed.json()["error"]["code"] == "unknown_coin"
    assert user.delete(f"/api/recurring/{rb['id']}").json() == {"ok": True}
    changed = user.patch(f"/api/rules/{rule['id']}", json={"params": {"dropPct": 8}, "status": "paused"})
    assert changed.status_code == 200, changed.text
    assert changed.json()["coins"] == ["ETH", "AERO"] and changed.json()["status"] == "paused"
    added = user.patch(f"/api/rules/{rule['id']}", json={"coins": ["ETH", "AERO", "SOL"]})
    assert added.json()["error"]["code"] == "unknown_coin"  # a coin no longer listed can't be added
    assert user.delete(f"/api/rules/{rule['id']}").json() == {"ok": True}
