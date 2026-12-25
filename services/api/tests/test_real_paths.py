"""Real money for crypto, every automated path end to end on fakes (no network): the owner's real book over HTTP
(X-Osprey-Book: real), the engine's calls, the scheduler's jobs and the swap worker's tick. An Osprey mix in Auto and
in Approve, Your own mix, a rule's stop-loss, a recurring buy, catch-up after real money was off, the controls, the
permission and what the real book refuses. Each trade is a swap on its way ('sending') until the worker books it.
"""

import uuid
from collections.abc import Iterator
from datetime import timedelta
from decimal import Decimal
from typing import Any

import pytest
from conftest import ADMIN_TOKEN, ENGINE_TOKEN, Env, save_fixture
from fakes_real import WALLET
from real_world import REAL_KEY, World, make, teardown
from sqlalchemy import select
from test_trading_subscriptions import add_bars, engine_decides

from osprey_api import scheduler
from osprey_api.models import Approval, CatchUp, LedgerEntry, RealSwap, RuleLot
from osprey_api.prices import Candle
from osprey_api.realcrypto.coins import by_coin
from osprey_api.trading import catchup

ENGINE = {"Authorization": f"Bearer {ENGINE_TOKEN}"}
ADMIN = {"Authorization": f"Bearer {ADMIN_TOKEN}"}
AH = "0x0000000000001ff3684f28c67538d4d072c22734"  # 0x's AllowanceHolder, lower case (FakeChain's key)


@pytest.fixture
def w(env: Env) -> Iterator[World]:
    world = make(env)
    world.deposit(500)
    for coin in ("USDC", "BTC", "ETH"):  # allowances already given: one swap per trade
        token = by_coin(coin)
        assert token is not None
        world.chain.state.allowances[(token.address.lower(), WALLET.lower(), AH)] = 10**30
    yield world
    teardown()


def price(w: World, coin: str, p: float) -> None:
    """The price moves on Coinbase, at 0x and on Base alike."""
    w.env.set_price(coin, p)
    w.zx.prices[coin] = w.chain.prices[coin] = Decimal(str(p))


def ok(r: Any) -> Any:
    assert r.status_code == 200, r.text
    return r.json()


def refused(r: Any) -> str:
    assert r.status_code == 400, r.text
    code: str = r.json()["error"]["code"]
    return code


def model_account(env: Env, btc: float, eth: float) -> None:
    ok(env.client.post("/api/internal/model-accounts/steady-mix", headers=ENGINE, json={
        "startedAt": env.clock.now().isoformat(), "startUsd": 10000, "valueUsd": 10000, "maxDrawdownPct": 0,
        "targets": {"BTC": btc, "ETH": eth}, "at": env.clock.now().isoformat()}))


def signals(env: Env, *targets: tuple[str, float]) -> None:
    """The engine's signals for steady-mix, in its order."""
    now = env.clock.now()
    ok(env.client.post("/api/internal/signals", headers=ENGINE, json={"signals": [{
        "id": str(uuid.uuid4()), "strategy": "steady-mix", "coin": coin, "direction": "buy" if share > 0 else "sell",
        "targetShare": share, "reason": f"{coin} drifted (test)", "priceAtDecision": 50000 if coin == "BTC" else 2000,
        "createdAt": now.isoformat(), "expiresAt": (now + timedelta(minutes=15)).isoformat()}
        for coin, share in targets]}))


def subscribe(w: World, **body: Any) -> dict[str, Any]:
    out: dict[str, Any] = ok(w.owner.post("/api/subscriptions", json={
        "strategy": "steady-mix", "allocationUsd": 150, "mode": "auto"} | body))
    return out


def sleeve(w: World, sub_id: str) -> dict[str, Any]:
    out: dict[str, Any] = next(s for s in ok(w.owner.get("/api/account"))["sleeves"] if s["subscriptionId"] == sub_id)
    return out


def swaps_of(w: World, **where: Any) -> list[RealSwap]:
    return [s for s in w.swaps() if all(getattr(s, k) == v for k, v in where.items())]


def owed(w: World) -> dict[str, str | None]:
    with w.env.session() as s:
        return {c.key: c.cause for c in s.scalars(select(CatchUp).where(CatchUp.user_key == REAL_KEY))}


def trades(w: World) -> list[tuple[str, str]]:
    """(side, coin) of each fill, oldest first."""
    return [(f.side, f.coin) for f in w.fills()]


# --- Osprey mixes ---

def test_an_osprey_mix_in_auto_swaps_and_a_rebalance_buys_with_its_sell_on_the_way(w: World) -> None:
    model_account(w.env, 0.6, 0.4)
    perm = ok(w.owner.post("/api/permission/grant", json={}))
    assert (perm["allowedCoins"], perm["maxPerTradeUsd"], perm["maxPerDayUsd"]) == (["BTC", "ETH"], 100.0, 1000.0)
    sub = subscribe(w)
    assert [(s.side, s.coin, s.status) for s in w.swaps()] == [("buy", "BTC", "queued"), ("buy", "ETH", "queued")]
    assert w.fills() == [] and sleeve(w, sub["id"])["qty"] == {}  # nothing is booked before Base says so
    w.drive()
    assert trades(w) == [("buy", "BTC"), ("buy", "ETH")]
    assert 89 < sleeve(w, sub["id"])["qty"]["BTC"] * 50000 < 90

    signals(w.env, ("BTC", 0), ("ETH", 0.9))  # sells first: the buy counts on the sell's cash on its way
    sell, buy = w.swaps()[-2:]
    assert (sell.side, sell.coin, buy.side, buy.coin) == ("sell", "BTC", "buy", "ETH")
    assert buy.status == "queued" and sleeve(w, sub["id"])["cash"] * 100 < 5_000 < buy.usd_cents  # more than its cash
    w.drive()
    assert trades(w)[2:] == [("sell", "BTC"), ("buy", "ETH")]
    got = sleeve(w, sub["id"])
    assert "BTC" not in got["qty"] and 89 < got["qty"]["ETH"] * 2000 < 91
    assert owed(w) == {}

    r = w.owner.get("/api/tax-export.csv")
    assert r.status_code == 200 and 'filename="osprey-real-trades.csv"' in r.headers["content-disposition"]
    assert r.text.startswith("# Real money on Base mainnet") and "Pretend" not in r.text


def test_an_osprey_mix_in_approve_is_sending_then_approved_or_failed_and_owed(w: World) -> None:
    model_account(w.env, 0.6, 0.4)
    sub = subscribe(w, mode="approve")
    asked = {a["coin"]: a for a in ok(w.owner.get("/api/approvals?status=pending"))}
    assert set(asked) == {"BTC", "ETH"} and w.swaps() == []
    got = ok(w.owner.post(f"/api/approvals/{asked['BTC']['id']}/approve"))
    assert got["approval"]["status"] == "sending" and got["fill"] is None and got["swap"]["status"] == "queued"
    save_fixture("real-approval", got)
    w.drive()
    [btc] = [a for a in ok(w.owner.get("/api/approvals")) if a["coin"] == "BTC"]
    with w.env.session() as s:
        row = s.get(Approval, btc["id"])
        assert btc["status"] == "approved" and row is not None and row.fill_id == w.fills()[0].id

    w.zx.variant = "gap"  # 0x's price is far from Coinbase's: refused before anything is signed
    got = ok(w.owner.post(f"/api/approvals/{asked['ETH']['id']}/approve"))
    assert got["approval"]["status"] == "sending"
    w.tick()
    [eth] = [a for a in ok(w.owner.get("/api/approvals")) if a["coin"] == "ETH"]
    assert eth["status"] == "failed" and len(w.fills()) == 1 and w.rpc() != [] and len(w.privy.sent) == 1
    assert owed(w) == {catchup.key_of(sub["id"], "ETH"): "price_gap"}
    w.zx.variant = None
    w.env.advance(minutes=5)
    scheduler.run_job("catch_up_retries", w.env.clock.now())
    [again] = ok(w.owner.get("/api/approvals?status=pending"))  # asked again
    assert again["coin"] == "ETH" and again["side"] == "buy"


def test_your_own_mix_swaps_its_own_settings_on_real_coins_only(w: World) -> None:
    add_bars(w.env, {"BTC": 50000, "ETH": 2000})
    ok(w.owner.post("/api/permission/grant", json={}))
    sol = w.owner.post("/api/subscriptions", json={"strategy": "own-mix", "allocationUsd": 150, "mode": "auto",
                                                   "settings": {"btcPct": 30, "ethPct": 0, "solPct": 20}})
    assert refused(sol) == "coin_not_real"
    sub = subscribe(w, strategy="own-mix", settings={"btcPct": 40, "ethPct": 40})
    assert engine_decides(w.env, "own-mix") == {"applied": 1, "dropped": 0}
    assert {(s.side, s.coin) for s in w.swaps()} == {("buy", "BTC"), ("buy", "ETH")}
    w.drive()
    got = sleeve(w, sub["id"])
    assert 59 < got["qty"]["BTC"] * 50000 < 60 and 59 < got["qty"]["ETH"] * 2000 < 60
    patch = w.owner.patch(f"/api/subscriptions/{sub['id']}", json={"settings": {"btcPct": 40, "ethPct": 0,
                                                                                 "solPct": 40}})
    assert refused(patch) == "coin_not_real"


def test_strategies_and_coins_not_on_the_real_list_are_refused(w: World) -> None:
    ok(w.owner.post("/api/permission/grant", json={}))
    assert refused(w.owner.post("/api/subscriptions", json={"strategy": "momentum-bold", "allocationUsd": 150,
                                                            "mode": "auto"})) == "coin_not_real"
    assert refused(w.owner.post("/api/rules", json={"template": "price_drop", "mode": "auto", "coins": ["SOL"],
                                                    "params": {"usd": 50, "dropPct": 5, "windowHours": 6,
                                                               "maxRunsPer30d": 1}})) == "coin_not_real"
    assert refused(w.owner.post("/api/recurring", json={"coin": "SOL", "usd": 25, "every": "hour",
                                                        "mode": "auto"})) == "coin_not_real"
    hand = w.owner.post("/api/trades", json={"coin": "SOL", "side": "buy", "usd": 10,
                                             "idempotencyKey": str(uuid.uuid4())})
    assert hand.status_code == 400 and w.swaps() == []


# --- a hand trade ---

def test_a_hand_trade_needs_its_own_key_and_answers_sending(w: World) -> None:
    assert refused(w.owner.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 20})) == "no_idempotency_key"
    key = str(uuid.uuid4())
    got = ok(w.owner.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 20, "idempotencyKey": key}))
    assert got["status"] == "sending" and got["swap"]["status"] == "queued" and got["swap"]["usd"] == 20.0
    save_fixture("real-trade", got)
    again = ok(w.owner.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 20, "idempotencyKey": key}))
    assert again["swap"]["id"] == got["swap"]["id"] and len(w.swaps()) == 1  # a retry is the same swap
    assert refused(w.owner.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 101,
                                                     "idempotencyKey": str(uuid.uuid4())})) == "real_trade_cap"
    w.drive()
    assert ok(w.owner.get("/api/real-money"))["crypto"]["recentSwaps"][0]["status"] == "confirmed"


# --- rules and recurring buys ---

def test_a_part_sold_stop_loss_closes_the_oldest_lots_first(w: World) -> None:
    """Buy the dip sells its lots in one sell: when only some of its legs trade, the rest stays open."""
    env = w.env
    ok(w.owner.post("/api/permission/grant", json={}))
    t = int((env.clock.now() - timedelta(hours=1)).timestamp()) // 300 * 300
    env.prices.add_candles("ETH", [Candle(t, 2000, 2000, 2000, 2000)])
    rule = ok(w.owner.post("/api/rules", json={"template": "buy_the_dip", "mode": "auto", "coins": ["ETH"], "params": {
        "dropPct": 5, "lookbackDays": 1, "buyPctOfCash": 10, "furtherDropPct": 5, "maxPctOfCash": 20,
        "stopLossPct": 10}}))
    for p in (1900, 1800):
        env.advance(minutes=1)
        price(w, "ETH", p)
        scheduler.run_job("rules", env.clock.now())
        w.drive()
    env.advance(minutes=1)
    price(w, "ETH", 1650)
    scheduler.run_job("rules", env.clock.now())
    [sell] = swaps_of(w, side="sell")
    with env.session() as s:
        first, second = s.scalars(select(RuleLot).where(RuleLot.rule_id == rule["id"]).order_by(RuleLot.at)).all()
        row = s.get(RealSwap, sell.id)
        assert row is not None
        row.status, row.done_e12 = "failed", first.qty_e12 + 10**6  # the first lot and a bit of the second
        row.done_at = env.clock.now()
        s.commit()
        ids, left = (first.id, second.id), second.qty_e12 - 10**6
    env.advance(minutes=1)
    scheduler.run_job("rules", env.clock.now())
    with env.session() as s:
        a, b = (s.get(RuleLot, i) for i in ids)
        assert a is not None and b is not None
        assert a.closed_at is not None and b.closed_at is None and b.qty_e12 == left


def test_a_stop_loss_retries_a_failed_swap_and_closes_its_lot_only_once_booked(w: World) -> None:
    env = w.env
    ok(w.owner.post("/api/permission/grant", json={}))
    t = int((env.clock.now() - timedelta(hours=1)).timestamp()) // 300 * 300
    env.prices.add_candles("ETH", [Candle(t, 2000, 2000, 2000, 2000)])
    rule = ok(w.owner.post("/api/rules", json={"template": "price_drop", "mode": "auto", "coins": ["ETH"], "params": {
        "usd": 100, "dropPct": 5, "windowHours": 6, "maxRunsPer30d": 1, "stopLossPct": 3}}))
    env.advance(minutes=1)
    price(w, "ETH", 1880)
    scheduler.run_job("rules", env.clock.now())
    [buy] = w.swaps()
    assert (buy.side, buy.coin, buy.usd_cents, buy.source_id) == ("buy", "ETH", 10_000, rule["id"])
    w.drive()
    env.advance(minutes=1)
    scheduler.run_job("rules", env.clock.now())  # the lot opens from the booked buy
    [lot] = ok(w.owner.get("/api/rules"))[0]["lots"]
    lot_qty = w.held("ETH")

    price(w, "ETH", 1820)  # 3.2% below the buy: the stop-loss sells the lot
    w.zx.variant = "gap"
    for _ in range(2):  # 0x's price is off twice: each swap ends without trading and is tried again
        env.advance(minutes=1)
        scheduler.run_job("rules", env.clock.now())
        w.tick()
        assert ok(w.owner.get("/api/rules"))[0]["lots"] == [lot]  # still open
    w.zx.variant = None
    env.advance(minutes=1)
    scheduler.run_job("rules", env.clock.now())
    sells = swaps_of(w, side="sell")
    assert [(s.decision_key or "")[-2:] for s in sells] == [":0", ":1", ":2"]
    assert [s.status for s in sells] == ["failed", "failed", "queued"]
    w.drive()
    env.advance(minutes=1)
    scheduler.run_job("rules", env.clock.now())
    assert ok(w.owner.get("/api/rules"))[0]["lots"] == []
    with w.env.session() as s:
        [closed] = s.scalars(select(RuleLot).where(RuleLot.rule_id == rule["id"]))
        assert closed.closed_at is not None and closed.qty_e12 == lot_qty
    assert trades(w) == [("buy", "ETH"), ("sell", "ETH")] and w.held("ETH") == 0


def test_a_recurring_buy_swaps_and_a_failed_run_is_retried(w: World) -> None:
    env = w.env
    ok(w.owner.post("/api/permission/grant", json={}))
    rb = ok(w.owner.post("/api/recurring", json={"coin": "BTC", "usd": 25, "every": "hour", "mode": "auto"}))
    env.advance(hours=1)
    w.zx.variant = "gap"
    scheduler.run_job("recurring_buys", env.clock.now())
    [first] = w.swaps()
    assert (first.source, first.coin, first.usd_cents, first.status) == ("recurring", "BTC", 2_500, "queued")
    assert owed(w) == {}  # owes nothing while on its way
    w.tick()
    assert w.swap(first.id).status == "failed" and owed(w) == {f"recurring:{rb['id']}": "price_gap"}
    w.zx.variant = None
    env.advance(minutes=5)
    scheduler.run_job("recurring_retries", env.clock.now())
    retry = w.swaps()[-1]
    assert retry.id != first.id and ":retry:" in (retry.decision_key or "") and owed(w) == {}
    w.drive()
    [f] = w.fills()
    assert (f.source, f.coin, f.usd_cents) == ("recurring", "BTC", 2_500) and owed(w) == {}


# --- catch-up and the controls ---

def test_a_mix_catches_up_once_real_money_is_turned_back_on(w: World) -> None:
    model_account(w.env, 0.6, 0.4)
    ok(w.owner.post("/api/permission/grant", json={}))
    sub = subscribe(w)
    w.drive()
    ok(w.owner.post("/api/real-money/crypto", json={"on": False}))
    signals(w.env, ("BTC", 0.3))
    assert owed(w) == {catchup.key_of(sub["id"], "BTC"): "real_money_off"} and len(w.swaps()) == 2
    ok(w.owner.post("/api/real-money/crypto", json={"on": True, "confirm": "REAL MONEY"}))
    sell = w.swaps()[-1]
    assert (sell.side, sell.coin, sell.status) == ("sell", "BTC", "queued")
    assert catchup.TAGS["real_on"] in (sell.signal_id or "")
    w.drive()
    assert trades(w)[-1] == ("sell", "BTC") and owed(w) == {}
    assert 44 < sleeve(w, sub["id"])["qty"]["BTC"] * 50000 < 46


def test_pause_and_the_kill_switch_stop_automatic_swaps_not_hand_ones(w: World) -> None:
    model_account(w.env, 0.6, 0.4)
    ok(w.owner.post("/api/permission/grant", json={}))
    sub = subscribe(w)
    w.drive()
    assert ok(w.owner.post("/api/me/pause"))["pause"]["reason"] == "user"
    signals(w.env, ("BTC", 0.3))
    assert owed(w) == {catchup.key_of(sub["id"], "BTC"): "paused"} and len(w.swaps()) == 2
    hand = ok(w.owner.post("/api/trades", json={"coin": "ETH", "side": "buy", "usd": 20,
                                                "idempotencyKey": str(uuid.uuid4())}))
    assert hand["status"] == "sending"
    w.drive()
    ok(w.owner.post("/api/me/resume"))
    ok(w.owner.post("/api/permission/grant", json={}))  # the catch-up runs once Auto-trade may again
    assert [(s.side, s.coin) for s in w.swaps()][-1] == ("sell", "BTC")
    w.drive()
    assert owed(w) == {}

    ok(w.env.client.post("/api/admin/kill-switch", headers=ADMIN, json={"on": True}))
    signals(w.env, ("ETH", 0.1))
    assert owed(w) == {catchup.key_of(sub["id"], "ETH"): "kill_switch"} and all(
        s.status == "confirmed" for s in w.swaps())


def test_the_permission_on_the_real_book_is_never_above_osprey_s_caps(w: World) -> None:
    got = ok(w.owner.post("/api/permission/grant", json={"maxPerTradeUsd": 500, "maxPerDayUsd": 5000}))
    assert (got["maxPerTradeUsd"], got["maxPerDayUsd"], got["allowedCoins"]) == (100.0, 1000.0, ["BTC", "ETH"])
    got = ok(w.owner.post("/api/permission/grant", json={"maxPerTradeUsd": 40}))
    assert (got["maxPerTradeUsd"], got["maxPerDayUsd"]) == (40.0, 1000.0)
    with w.env.session() as s:
        e = s.scalars(select(LedgerEntry).where(LedgerEntry.user_key == REAL_KEY,
                                                LedgerEntry.kind == "permission_granted")
                      .order_by(LedgerEntry.seq.desc())).first()
        assert e is not None and e.detail is not None
        assert e.detail.startswith("Real money. Swaps only, through 0x on Base, in BTC, ETH")
        assert w.policy_id in e.detail and "Pretend" not in e.detail
