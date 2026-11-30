"""Regression tests for the review fixes: money, permission, concurrency and API contract.

Races are made deterministic by holding an account lock in the test thread (as a request that has just taken it
would) or, where the window is between two statements, by starting a real request inside that window."""

import threading
import time
import uuid
from collections.abc import Callable
from datetime import timedelta
from typing import Any

import pytest
from conftest import Env
from fastapi.testclient import TestClient
from sqlalchemy import select
from test_freepool_rules import bar, fills, make_rule, rule_now, run
from test_trading_risk import post_signals, signal
from test_trading_subscriptions import model_account

from osprey_api import accounts, scheduler
from osprey_api.freepool import rules
from osprey_api.models import Fill, Pool, RuleLot, Subscription, User
from osprey_api.prices import Candle
from osprey_api.trading import subscriptions

WAIT = 0.5  # long enough for the other thread to reach the lock it waits on


def ok(r: Any) -> Any:
    assert r.status_code == 200, r.text
    return r.json()


def pending(user: TestClient) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = ok(user.get("/api/approvals?status=pending"))
    return out


def subscribe(user: TestClient, **body: Any) -> dict[str, Any]:
    out: dict[str, Any] = ok(user.post("/api/subscriptions", json={
        "strategy": "dip-buy-btc", "allocationUsd": 1000, "mode": "auto", "confirmAboveLevel": True} | body))
    return out


def sleeve_btc(user: TestClient, sub_id: str) -> float:
    s = next(x for x in ok(user.get("/api/subscriptions")) if x["id"] == sub_id)
    return float(s["sleeve"]["qty"].get("BTC", 0))


def link_and_deposit(user: TestClient, usd: float) -> None:
    ok(user.post("/api/bank/link", json={"name": "Pretend Bank", "last4": "1234"}))
    ok(user.post("/api/bank/deposit", json={"usd": usd}))


class Bg:
    """Runs fn in a thread; keeps its result or the exception it raised."""

    def __init__(self, fn: Callable[[], Any]) -> None:
        self.result: Any = None
        self.error: BaseException | None = None

        def go() -> None:
            try:
                self.result = fn()
            except BaseException as e:  # noqa: BLE001
                self.error = e

        self.thread = threading.Thread(target=go)
        self.thread.start()

    def join(self, timeout: float = 20) -> "Bg":
        self.thread.join(timeout)
        assert not self.thread.is_alive(), "thread still running (hung)"
        assert self.error is None, self.error
        return self


# --- the pretend bank ---

def test_a_deposit_is_credited_once_and_committed_inside_the_lock(env: Env) -> None:
    # The job and POST /dev/finish-transfers both list the same pending deposit: only one may credit it.
    a = env.device_client()
    link_and_deposit(a, 1000)
    now = env.advance(seconds=21)
    with accounts.account_lock(ok(a.get("/api/account"))["id"]):  # A's own trade holds the lock for a moment
        dev = Bg(lambda: a.post("/api/dev/finish-transfers"))
        time.sleep(WAIT)  # the dev route has listed the deposit as pending and waits for the lock
        scheduler.run_job("bank_transfers", now)  # same thread: re-enters the lock
    assert dev.join().result.status_code == 200
    assert ok(a.get("/api/account"))["free"]["cash"] == 11_000
    assert [x["kind"] for x in ok(a.get("/api/activity"))].count("cash_in") == 1

    # The job credits C, then waits for D's lock: C's hand buy in that gap must see C's deposit.
    c, d = env.device_client(), env.device_client()
    link_and_deposit(c, 1000)
    env.advance(seconds=1)
    link_and_deposit(d, 1000)
    now = env.advance(seconds=21)
    with accounts.account_lock(ok(d.get("/api/account"))["id"]):
        job = Bg(lambda: scheduler.run_job("bank_transfers", now))
        time.sleep(WAIT)  # C credited; the job waits for D's lock
        buy = Bg(lambda: c.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 100}))
        time.sleep(WAIT)
    job.join()
    assert buy.join().result.status_code == 200
    assert ok(c.get("/api/account"))["free"]["cash"] == 10_900
    assert ok(d.get("/api/account"))["free"]["cash"] == 11_000


def test_a_deposit_that_lands_after_a_reset_is_cash_in_not_profit(env: Env, user: TestClient) -> None:
    link_and_deposit(user, 500)  # pending for 20 s
    ok(user.post("/api/account/reset"))
    scheduler.run_job("bank_transfers", env.advance(seconds=21))
    acc = ok(user.get("/api/account"))
    assert (acc["totalValueUsd"], acc["pnlUsd"], acc["dayChangeUsd"]) == (10_500, 0, 0)


# --- approvals ---

def test_approved_lot_and_sell_to_zero_sells_are_sized_at_todays_price(env: Env) -> None:
    # An Approve-mode stop-loss sells the lot even after a small tick down.
    user = env.device_client()
    bar(env, "BTC", 50_000, timedelta(hours=1))
    make_rule(user, "price_drop", {"coin": "BTC", "usd": 1000, "dropPct": 5, "windowHours": 24, "maxRunsPer30d": 5,
                                   "stopLossPct": 10}, mode="approve")
    run(env, 47_500)
    [buy] = pending(user)
    ok(user.post(f"/api/approvals/{buy['id']}/approve"))
    run(env)  # the lot opens
    run(env, 42_700)  # 10.1% down: the stop-loss waits for the OK
    [sell] = pending(user)
    env.advance(seconds=5)
    env.set_price("BTC", 42_690)
    r = ok(user.post(f"/api/approvals/{sell['id']}/approve"))
    assert r["fill"]["side"] == "sell" and r["fill"]["usd"] < sell["usd"]
    assert "BTC" not in ok(user.get("/api/account"))["free"]["qty"]
    run(env)
    assert rule_now(user)["lots"] == []

    # Hold this mix with ETH's target at 0 (Approve is the default): the sell sells all the ETH.
    mix = env.device_client()
    ok(mix.post("/api/trades", json={"coin": "ETH", "side": "buy", "usd": 1000}))
    ok(mix.put("/api/me/limits", json={"maxPerTradeUsd": 100_000, "maxPerDayUsd": 1_000_000}))
    ok(mix.put("/api/hold-mix", json={"enabled": True, "cryptoSharePct": 40, "btcSplitPct": 100}))
    scheduler.run_job("hold_mix", env.advance(minutes=5))
    [eth_sell] = [p for p in pending(mix) if p["coin"] == "ETH"]
    env.advance(seconds=5)
    env.set_price("ETH", 1_999)
    assert ok(mix.post(f"/api/approvals/{eth_sell['id']}/approve"))["fill"]["side"] == "sell"
    assert "ETH" not in ok(mix.get("/api/account"))["free"]["qty"]


def test_a_failed_approve_is_a_400_and_saves_the_approval(env: Env, user: TestClient) -> None:
    ok(user.put("/api/hold-mix", json={"enabled": True, "cryptoSharePct": 40, "btcSplitPct": 50, "mode": "approve"}))
    ok(user.post("/api/hold-mix/rebalance"))
    a = pending(user)[0]
    env.advance(minutes=31)
    r = user.post(f"/api/approvals/{a['id']}/approve")
    assert r.status_code == 400 and r.json()["error"]["code"] == "expired"
    assert next(x for x in ok(user.get("/api/approvals")) if x["id"] == a["id"])["status"] == "expired"


# --- hold this mix ---

def test_reset_starts_the_hold_mix_wait_again(env: Env, user: TestClient) -> None:
    ok(user.post("/api/permission/grant", json={}))
    hm = ok(user.put("/api/hold-mix", json={"enabled": True, "cryptoSharePct": 40, "btcSplitPct": 50,
                                            "mode": "auto"}))
    assert (hm["bandPct"], hm["capPer30d"]) == (50, 1)  # pool over $5,000
    scheduler.run_job("hold_mix", env.advance(minutes=5))
    assert ok(user.get("/api/hold-mix"))["lastRebalanceAt"] is not None
    ok(user.post("/api/account/reset"))
    assert ok(user.get("/api/hold-mix"))["lastRebalanceAt"] is None
    ok(user.put("/api/hold-mix", json={"enabled": True}))
    scheduler.run_job("hold_mix", env.advance(minutes=5))
    assert ok(user.get("/api/account"))["free"]["qty"].get("BTC", 0) > 0  # the fresh account got its mix


# --- the auto-trading permission ---

def test_a_grant_covers_the_coins_of_an_above_level_strategy(env: Env, user: TestClient) -> None:
    model_account(env, "momentum-bold", {"BTC": 0.3, "SOL": 0.3, "LINK": 0.3})
    assert ok(user.post("/api/permission/grant"))["allowedCoins"] == ["BTC", "ETH", "USDC"]  # Steady, no strategy yet
    sub = subscribe(user, strategy="momentum-bold", allocationUsd=3000)
    assert set(sub["sleeve"]["qty"]) == {"BTC"}  # granted before subscribing: SOL and LINK aren't covered yet
    blocked = [m["body"] for m in ok(user.get("/api/inbox")) if m["kind"] == "blocked"]
    assert len(blocked) == 2 and all("Turn it on again in Account to include it." in b for b in blocked)
    coins = ok(user.post("/api/permission/grant"))["allowedCoins"]  # granting again covers the strategy's coins
    assert coins == ["BTC", "ETH", "USDC", "SOL", "LINK", "AAVE", "UNI", "AERO", "AVAX"]
    env.advance(minutes=1)
    ok(env.client.post("/api/dev/test-signal", json={"strategy": "momentum-bold", "coin": "SOL", "targetShare": 0.3}))
    assert next(s for s in ok(user.get("/api/subscriptions")) if s["id"] == sub["id"])["sleeve"]["qty"]["SOL"] > 0


def test_an_auto_stop_loss_sells_a_coin_the_permission_no_longer_covers(env: Env, user: TestClient) -> None:
    ok(user.put("/api/me/risk-level", json={"level": "balanced", "confirmAbove": True}))
    ok(user.post("/api/permission/grant"))
    bar(env, "SOL", 70, timedelta(hours=1))
    make_rule(user, "price_drop", {"coin": "SOL", "usd": 100, "dropPct": 5, "windowHours": 24, "maxRunsPer30d": 4,
                                   "stopLossPct": 10})
    run(env, 66, "SOL")  # 5.7% fall: buys the lot
    assert len(rule_now(user)["lots"]) == 1
    ok(user.put("/api/me/risk-level", json={"level": "steady"}))
    ok(user.post("/api/me/pause"))
    ok(user.post("/api/me/resume"))
    assert ok(user.post("/api/permission/grant"))["allowedCoins"] == ["BTC", "ETH", "USDC"]
    run(env, 59, "SOL")  # 10.6% below the 66 buy price: stop-loss
    assert "blocked" not in [a["kind"] for a in ok(user.get("/api/activity"))]
    assert fills(user)[-1]["side"] == "sell" and rule_now(user)["lots"] == []


# --- recurring buys and amounts ---

def test_a_recurring_buy_can_be_paused_after_its_coin_leaves_the_level(env: Env, user: TestClient) -> None:
    ok(user.put("/api/me/risk-level", json={"level": "bold", "confirmAbove": True}))
    rb = ok(user.post("/api/recurring", json={"coin": "SOL", "usd": 25, "every": "hour", "mode": "auto"}))
    ok(user.put("/api/me/risk-level", json={"level": "steady"}))
    assert ok(user.patch(f"/api/recurring/{rb['id']}", json={"status": "paused"}))["status"] == "paused"
    assert ok(user.patch(f"/api/recurring/{rb['id']}", json={"mode": "approve"}))["mode"] == "approve"
    r = user.patch(f"/api/recurring/{rb['id']}", json={"coin": "LINK"})  # a new coin is still checked
    assert r.status_code == 400 and r.json()["error"]["code"] == "coin_not_allowed"


def test_bad_amounts_are_4xx_errors(env: Env) -> None:
    c = TestClient(env.app, headers={"X-Device-Id": str(uuid.uuid4())}, raise_server_exceptions=False)
    rb = ok(c.post("/api/recurring", json={"coin": "BTC", "usd": 25, "every": "hour", "mode": "auto"}))
    for r in (c.patch(f"/api/recurring/{rb['id']}", json={"usd": None}),
              c.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 1e17})):
        assert 400 <= r.status_code < 500 and "error" in r.json(), r.text


# --- hand trades: sell all ---

def test_sell_all_sells_everything_at_the_servers_price(env: Env, user: TestClient) -> None:
    for down, up in ((50_000, "49990"), (49_990, "50010")):  # a tick down, then a tick up, after the app's price
        ok(user.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 1000}))
        shown = int(ok(user.get("/api/account"))["free"]["qty"]["BTC"] * down * 100) / 100
        env.advance(seconds=15)
        env.set_price("BTC", up)
        r = ok(user.post("/api/trades", json={"coin": "BTC", "side": "sell", "usd": shown, "all": True}))
        assert "BTC" not in r["account"]["free"]["qty"], r["account"]["free"]
    r = user.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 10, "all": True})
    assert r.status_code == 400 and r.json()["error"]["code"] == "bad_order"


# --- Activity and Inbox paging ---

def page_all(user: TestClient, path: str) -> list[str]:
    """Pages a newest-first list one item at a time with before=<the last item's id>."""
    seen: list[str] = []
    for _ in range(100):
        rows = ok(user.get(path, params={"limit": 1} | ({"before": seen[-1]} if seen else {})))
        if not rows:
            break
        seen.append(rows[0]["id"])
    return seen


def test_paging_keeps_entries_written_at_the_same_time(env: Env, user: TestClient) -> None:
    ok(user.put("/api/hold-mix", json={"enabled": True, "cryptoSharePct": 40, "btcSplitPct": 50, "mode": "approve"}))
    env.advance(seconds=1)
    res = ok(user.post("/api/hold-mix/rebalance"))["results"]
    assert [r["status"] for r in res] == ["pending", "pending"]  # two approvals written with the same `now`
    for path in ("/api/activity", "/api/inbox"):
        assert page_all(user, path) == [e["id"] for e in ok(user.get(path, params={"limit": 200}))]
    assert user.get("/api/activity", params={"before": str(uuid.uuid4())}).status_code == 404


# --- concurrency: strategies ---

def test_a_strategy_run_writes_nothing_before_it_has_the_lock(env: Env) -> None:
    user = env.device_client()
    ok(user.post("/api/permission/grant"))
    t = int(env.clock.now().timestamp()) // 300 * 300 - 300
    for coin, p in {"BTC": 50_000, "ETH": 2000}.items():
        env.prices.add_candles(coin, [Candle(t, p, p, p, p)])
    sub = subscribe(user, strategy="steady-mix", settings={"cryptoSharePct": 60}, confirmAboveLevel=False)
    env.advance(minutes=5)
    env.set_price("BTC", 100_000)  # BTC drifted: the next 5-minute run rebalances
    t = int(env.clock.now().timestamp()) // 300 * 300 - 300
    for coin, p in {"BTC": 100_000, "ETH": 2000}.items():
        env.prices.add_candles(coin, [Candle(t, p, p, p, p)])
    now = env.clock.now()
    with env.session() as s:  # the user's PATCH (pause): get_own, then update()
        row = s.get(Subscription, sub["id"])
        assert row is not None
        owner = s.get(User, row.user_key)
        assert owner is not None
        with accounts.account_lock(row.account_id):  # the PATCH has just taken the account lock
            job = Bg(lambda: scheduler.run_job("strategy_runs", now))
            time.sleep(WAIT)  # the run waits for the lock, with nothing written yet
            subscriptions.update(s, owner, row, now, status="paused")  # SQLite: "database is locked" if it had
    job.join()
    assert next(x for x in ok(user.get("/api/subscriptions")) if x["id"] == sub["id"])["status"] == "paused"


def test_a_signal_fan_out_reads_pause_and_mode_at_trade_time(env: Env) -> None:
    a, b, c = env.device_client(), env.device_client(), env.device_client()
    subs = {}
    for name, u in (("a", a), ("b", b), ("c", c)):
        ok(u.post("/api/permission/grant"))
        subs[name] = subscribe(u)["id"]  # no bars yet: each sleeve starts in cash
        env.advance(seconds=1)
    with accounts.account_lock(ok(a.get("/api/account"))["id"]):  # A's request holds A's lock
        fan = Bg(lambda: post_signals(env, signal(env, "sig-1", 0.5)))
        time.sleep(WAIT)  # take() has listed all three subscriptions and waits on A's lock
        assert ok(b.patch(f"/api/subscriptions/{subs['b']}", json={"status": "paused"}))["status"] == "paused"
        assert ok(c.patch(f"/api/subscriptions/{subs['c']}", json={"mode": "approve"}))["mode"] == "approve"
    fan.join()
    assert sleeve_btc(a, subs["a"]) > 0
    assert (sleeve_btc(b, subs["b"]), sleeve_btc(c, subs["c"]), len(pending(c))) == (0, 0, 1)


def test_the_loss_limit_job_values_a_sleeve_inside_the_lock(env: Env, monkeypatch: pytest.MonkeyPatch) -> None:
    user = env.device_client()
    ok(user.post("/api/permission/grant"))
    sub = subscribe(user, lossLimitPct=30)  # a $1,000 sleeve, all cash
    with env.session() as s:
        sleeve_id = s.scalars(select(Pool.id).where(Pool.key == sub["id"])).one()
    real, main = accounts.holdings, threading.current_thread()
    buys: list[Bg] = []

    def holdings(session: Any, pool_id: str) -> dict[str, int]:
        # The job has read the sleeve's cash; an engine buy tries to commit before it reads the coins.
        if not buys and pool_id == sleeve_id and threading.current_thread() is main:
            buys.append(Bg(lambda: post_signals(env, signal(env, "sig-1", 0.5))))
            time.sleep(WAIT)
            assert buys[0].thread.is_alive()  # it waits for the job's lock
        return real(session, pool_id)

    monkeypatch.setattr(accounts, "holdings", holdings)
    scheduler.run_job("subscription_loss_limits", env.clock.now())
    monkeypatch.setattr(accounts, "holdings", real)
    buys[0].join()
    assert sleeve_btc(user, sub["id"]) > 0  # the buy went through after the job
    with env.session() as s:
        row = s.get(Subscription, sub["id"])
        assert row is not None and row.peak_cents == 100_000
    scheduler.run_job("subscription_loss_limits", env.advance(minutes=5))  # same prices
    got = next(x for x in ok(user.get("/api/subscriptions")) if x["id"] == sub["id"])
    assert (got["status"], got["pausedReason"]) == ("active", None)


# --- concurrency: rules ---

def test_a_sold_rule_lot_is_closed_even_if_the_first_run_crashed(env: Env, monkeypatch: pytest.MonkeyPatch) -> None:
    user = env.device_client()
    ok(user.post("/api/permission/grant"))
    bar(env, "BTC", 50_000, timedelta(hours=1))
    make_rule(user, "price_drop", {"coin": "BTC", "usd": 1000, "dropPct": 5, "windowHours": 24, "maxRunsPer30d": 5,
                                   "stopLossPct": 10})
    run(env, 47_500)  # the rule buys $1,000: one lot
    lot_btc = ok(user.get("/api/account"))["free"]["qty"]["BTC"]
    ok(user.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 2000}))  # BTC bought by hand
    hand_btc = ok(user.get("/api/account"))["free"]["qty"]["BTC"] - lot_btc
    real = rules.submit

    def submit_then_crash(*args: Any, **kw: Any) -> Any:
        real(*args, **kw)  # the stop-loss sell commits ...
        raise RuntimeError("process restarted here")  # ... and the run dies before closing the lot

    monkeypatch.setattr(rules, "submit", submit_then_crash)
    run(env, 42_700)  # 10.1% below the lot's buy price
    monkeypatch.setattr(rules, "submit", real)
    run(env)  # same day: the repeat says "filled", so the lot closes
    with env.session() as s:
        assert s.scalars(select(RuleLot).where(RuleLot.closed_at.is_(None))).all() == []
    env.clock.set(env.clock.now().replace(hour=1) + timedelta(days=1))
    env.set_price("BTC", 42_700)
    scheduler.run_job("rules", env.clock.now())  # the next UTC day: nothing more to sell
    with env.session() as s:
        assert len(s.scalars(select(Fill).where(Fill.rule_id.is_not(None), Fill.side == "sell")).all()) == 1
    assert abs(ok(user.get("/api/account"))["free"]["qty"].get("BTC", 0) - hand_btc) < 1e-6
