"""Strategies catalog, subscriptions (starting position in both modes, sleeves, stop), engine signals fan-out, the
engine's decisions for subscriptions on their own settings, a subscription's loss limit, halted strategies."""

import copy
import json
from dataclasses import replace
from datetime import timedelta

import pytest
from conftest import Env, save_fixture
from fastapi.testclient import TestClient
from osprey_strategies import Bar, by_slug, own_mix
from sqlalchemy import select
from test_trading_risk import ADMIN, ENGINE, kinds, post_signals, signal

from osprey_api import scheduler
from osprey_api.config import get_settings, set_settings
from osprey_api.models import Fill, InboxMessage, Subscription, iso
from osprey_api.prices import Candle
from osprey_api.risklevels import TRADE_COINS, strategy_level
from osprey_api.trading import subscriptions


def add_bars(env: Env, prices: dict[str, float]) -> None:
    """One closed 5-minute bar per coin ending now, at `prices`."""
    t = int(env.clock.now().timestamp()) // 300 * 300 - 300
    for coin, p in prices.items():
        env.prices.add_candles(coin, [Candle(t, p, p, p, p)])


def subscribe(user: TestClient, **body: object) -> dict:  # type: ignore[type-arg]
    r = user.post("/api/subscriptions", json={"strategy": "steady-mix", "allocationUsd": 1000, "mode": "auto"} | body)
    assert r.status_code == 200, r.text
    out: dict = r.json()  # type: ignore[type-arg]
    return out


def engine_decisions(env: Env, slug: str = "steady-mix") -> list[dict]:  # type: ignore[type-arg]
    """What the engine of `slug` would post now: it fetches its work list and calls decide() for each subscription
    on the test's candles, as osprey_engine's desk does on Nautilus's bars."""
    entry, now = by_slug(slug), env.clock.now()
    since = int(now.timestamp()) - (entry.spec.history_hours + 1) * 3600
    bars = {c: [Bar(b.t, b.open, b.high, b.low, b.close) for b in env.prices.candles(c, since)]
            for c in entry.spec.coins}
    out = []
    for job in env.client.get(f"/api/internal/strategies/{slug}/work", headers=ENGINE).json()["subscriptions"]:
        state = copy.deepcopy(job["state"])
        d = entry.decide(bars, job["settings"], state, now)
        if d is not None or state != job["state"]:
            out.append({"subscriptionId": job["id"], "rev": job["rev"], "state": state, "at": iso(now),
                        "targets": d.targets if d else None, "reason": d.reason if d else None})
    return out


def engine_decides(env: Env, slug: str = "steady-mix") -> dict[str, int]:
    """The engine's round for `slug`: decide for every subscription on its own settings and post what changed."""
    r = env.client.post("/api/internal/decisions", headers=ENGINE, json={"decisions": engine_decisions(env, slug)})
    assert r.status_code == 200, r.text
    out: dict[str, int] = r.json()
    return out


def model_account(env: Env, slug: str, targets: dict[str, float]) -> None:
    t = env.clock.now()
    r = env.client.post(f"/api/internal/model-accounts/{slug}", headers=ENGINE, json={
        "startedAt": iso(t - timedelta(days=1)), "startUsd": 10_000, "valueUsd": 10_250, "maxDrawdownPct": 1.5,
        "targets": targets, "at": iso(t)})
    assert r.json() == {"ok": True}


def test_catalog_with_model_account(env: Env) -> None:
    cards = env.client.get("/api/strategies").json()
    assert [c["slug"] for c in cards] == [
        "cash-first-mix", "steady-mix", "dip-buy-btc", "momentum-bold", "momentum-explorer", "own-mix"]
    assert all(c["placeholder"] != c["own"] and not c["halted"] and c["modelAccount"] is None for c in cards)
    assert cards[1]["lossLimitOptions"] == [5, 10, 15, 20, 25, 30, 35]  # suggestions; the last is recommended
    assert cards[1]["settings"][0] | {"help": ""} == {
        "key": "cryptoSharePct", "label": "Crypto share", "help": "", "unit": "%", "options": [20, 30, 40, 50, 60],
        "default": 40, "min": 5, "max": 80, "off": False}
    assert "the lab" not in json.dumps(cards).lower()  # owner, 2026-12-05: the app doesn't say "not tested by the lab"
    assert env.client.post("/api/internal/model-accounts/steady-mix", json={}).status_code == 401
    model_account(env, "steady-mix", {"BTC": 0.24, "ETH": 0.16})
    ma = env.client.get("/api/strategies/steady-mix").json()["modelAccount"]
    assert ma["returnPct"] == 2.5 and ma["targets"] == {"BTC": 0.24, "ETH": 0.16} and len(ma["series"]) == 1
    assert env.client.get("/api/strategies/nope").status_code == 404
    save_fixture("strategies", env.client.get("/api/strategies").json())


def test_default_settings_start_from_the_engine_targets_in_auto(env: Env, user: TestClient) -> None:
    model_account(env, "steady-mix", {"BTC": 0.24, "ETH": 0.16})
    user.post("/api/permission/grant")
    sub = subscribe(user)
    assert sub["customSettings"] is False and sub["lossLimitPct"] == 35 and sub["status"] == "active"
    assert sub["sleeve"]["cash"] == 600.12 and sub["sleeve"]["qty"] == {"BTC": 0.0047856, "ETH": 0.0797}
    acts = user.get("/api/activity").json()
    assert [a["kind"] for a in acts] == ["trade", "trade", "subscription_started", "permission_granted"]
    assert acts[0]["why"] == "Starting position: 24% BTC, 16% ETH, 60% cash, the same as the strategy's model account."
    assert user.get("/api/account").json()["free"]["cash"] == 9000
    save_fixture("subscription", sub)
    save_fixture("subscriptions", user.get("/api/subscriptions").json())


def test_custom_settings_start_with_the_engines_decision_in_approve_mode(env: Env, user: TestClient) -> None:
    add_bars(env, {"BTC": 50_000, "ETH": 2000})
    sub = subscribe(user, mode="approve", settings={"cryptoSharePct": 60})
    assert sub["customSettings"] is True and sub["settings"]["cryptoSharePct"] == 60
    assert sub["sleeve"]["cash"] == 1000 and user.get("/api/approvals?status=pending").json() == []
    assert kinds(user) == ["subscription_started"]  # the API decided nothing: it waits for the engine
    assert engine_decides(env) == {"applied": 1, "dropped": 0}
    assert engine_decides(env) == {"applied": 0, "dropped": 0}  # nothing new to decide from the kept state
    pending = user.get("/api/approvals?status=pending").json()
    assert sorted((a["coin"], a["usd"]) for a in pending) == [("BTC", 360), ("ETH", 240)]
    assert pending[0]["sourceName"] == "Steady mix"
    save_fixture("approvals", pending)
    btc = next(a for a in pending if a["coin"] == "BTC")
    res = user.post(f"/api/approvals/{btc['id']}/approve").json()
    assert res["approval"]["status"] == "approved" and res["fill"]["usd"] == 360
    save_fixture("approval-result", res)
    eth = next(a for a in pending if a["coin"] == "ETH")
    assert user.post(f"/api/approvals/{eth['id']}/skip").json()["approval"]["status"] == "skipped"
    assert user.post(f"/api/approvals/{eth['id']}/approve").json()["error"]["code"] == "already_skipped"


def test_bad_requests(env: Env, user: TestClient) -> None:
    def err(**body: object) -> str:
        r = user.post("/api/subscriptions", json={"strategy": "momentum-bold", "allocationUsd": 100,
                                                  "mode": "approve"} | body)
        assert r.status_code == 400, r.text
        return str(r.json()["error"]["code"])

    assert err(allocationUsd=5) == "too_small"
    assert err(allocationUsd=20_000) == "not_enough_cash"
    assert err(settings={"topK": 9}) == "bad_settings"
    assert err(lossLimitPct=96) == "bad_loss_limit" and err(lossLimitPct=0.5) == "bad_loss_limit"
    assert err(strategy="nope") == "unknown_strategy"
    assert subscribe(user, strategy="momentum-bold")["lossLimitPct"] == 60


def test_your_own_mix_takes_its_level_from_the_mix(env: Env, user: TestClient) -> None:
    add_bars(env, {"BTC": 50_000, "ETH": 2000})
    user.post("/api/permission/grant")

    def post(**body: object) -> dict:  # type: ignore[type-arg]
        r = user.post("/api/subscriptions", json={"strategy": "own-mix", "allocationUsd": 1000, "mode": "auto"} | body)
        assert r.status_code == 400, r.text
        out: dict = r.json()["error"]  # type: ignore[type-arg]
        return out

    e = post(settings={"btcPct": 100, "ethPct": 0})
    assert e["code"] == "bad_settings" and e["message"] == "No risk level allows 100% BTC. Try less in any one coin."
    assert post(settings={"btcPct": 60, "ethPct": 50})["message"] == ("Your coins add up to 110%. Keep them at 100% "
                                                                       "or less: the rest is cash.")
    assert post(settings={"btcPct": 0, "ethPct": 0})["message"] == "Pick at least one coin for your mix."
    # a typed loss limit may be above the level's budget (Balanced: 45, our recommendation)
    # 64% BTC, 16% ETH, 20% cash: Balanced, no confirm (customers have no level since 2026-12-05)
    sub = subscribe(user, strategy="own-mix", settings={"btcPct": 64, "ethPct": 16}, lossLimitPct=47.5)
    assert sub["customSettings"] is True and sub["lossLimitPct"] == 47.5 and sub["sleeve"]["qty"] == {}
    assert engine_decides(env, "own-mix") == {"applied": 1, "dropped": 0}  # its own engine: no model account
    sub = user.get("/api/subscriptions").json()[0]
    assert 637 < sub["sleeve"]["qty"]["BTC"] * 50_000 < 640  # Balanced's 70% cap, not Steady's 60%, applies
    acts = user.get("/api/activity").json()
    assert acts[2]["detail"].endswith("Your own mix, not one of ours.")

    path = f"/api/subscriptions/{sub['id']}"
    assert user.patch(path, json={"settings": {"btcPct": 76}}).json()["error"]["code"] == "bad_settings"
    got = user.patch(path, json={"settings": {"btcPct": 32, "ethPct": 8}}).json()  # 32% BTC, 8% ETH: Steady
    assert got["lossLimitPct"] == 47.5 and got["settings"]["btcPct"] == 32  # the typed limit is kept
    assert user.get("/api/activity").json()[0]["detail"] == "Settings changed."
    assert user.patch(path, json={"settings": {"btcPct": 64, "ethPct": 16}}).status_code == 200
    r = env.client.post("/api/internal/signals", headers=ENGINE,
                        json={"signals": [signal(env, "own-1", 0.5, strategy="own-mix")]})
    assert r.status_code == 404  # your own mix has no model account, so no signals of its own


def test_your_own_mix_takes_any_coins_and_sells_one_taken_out(env: Env, user: TestClient) -> None:
    prices: dict[str, float] = {"BTC": 50_000, "ETH": 2000, "SOL": 100, "XRP": 2}
    add_bars(env, prices)
    for coin, p in prices.items():
        env.set_price(coin, p)
    user.post("/api/permission/grant")
    sub = subscribe(user, strategy="own-mix", settings={"btcPct": 30, "ethPct": 0, "solPct": 20})
    assert strategy_level(own_mix.SPEC, sub["settings"]) == "balanced"  # SOL: the first level that has it
    assert engine_decides(env, "own-mix") == {"applied": 1, "dropped": 0}
    qty = user.get("/api/subscriptions").json()[0]["sleeve"]["qty"]
    assert set(qty) == {"BTC", "SOL"} and 199 < qty["SOL"] * 100 < 200
    path = f"/api/subscriptions/{sub['id']}"
    got = user.patch(path, json={"settings": {"solPct": 0, "xrpPct": 10}}).json()
    assert strategy_level(own_mix.SPEC, got["settings"]) == "explorer"  # XRP: only Explorer has it
    env.advance(minutes=1)
    assert engine_decides(env, "own-mix") == {"applied": 1, "dropped": 0}
    qty = user.get("/api/subscriptions").json()[0]["sleeve"]["qty"]
    assert set(qty) == {"BTC", "XRP"}  # SOL, out of the mix, was sold
    assert user.get("/api/activity").json()[0]["why"].startswith("Your settings changed, so it moved to 30% BTC, "
                                                                 "10% XRP, 60% cash")


def test_a_mix_all_in_coins_swaps_a_coin_with_the_cash_of_the_one_sold(env: Env, user: TestClient) -> None:
    prices: dict[str, float] = {"BTC": 50_000, "SOL": 100, "XRP": 2}
    add_bars(env, prices)
    for coin, p in prices.items():
        env.set_price(coin, p)
    user.post("/api/permission/grant")
    sub = subscribe(user, strategy="own-mix", settings={"btcPct": 50, "ethPct": 0, "solPct": 50})
    assert engine_decides(env, "own-mix") == {"applied": 1, "dropped": 0}
    assert user.get("/api/subscriptions").json()[0]["sleeve"]["cash"] < 1  # all in coins
    user.patch(f"/api/subscriptions/{sub['id']}", json={"settings": {"solPct": 0, "xrpPct": 50}})
    env.advance(minutes=1)
    assert engine_decides(env, "own-mix") == {"applied": 1, "dropped": 0}
    sleeve = user.get("/api/subscriptions").json()[0]["sleeve"]
    assert set(sleeve["qty"]) == {"BTC", "XRP"} and sleeve["qty"]["XRP"] * 2 > 490  # bought with SOL's cash


def test_approve_each_trade_asks_for_a_swap_buy_paid_by_the_sale_beside_it(env: Env, user: TestClient) -> None:
    prices: dict[str, float] = {"BTC": 50_000, "SOL": 100, "XRP": 2}
    add_bars(env, prices)
    for coin, p in prices.items():
        env.set_price(coin, p)
    user.post("/api/permission/grant")
    sub = subscribe(user, strategy="own-mix", settings={"btcPct": 50, "ethPct": 0, "solPct": 50})
    assert engine_decides(env, "own-mix") == {"applied": 1, "dropped": 0}
    path = f"/api/subscriptions/{sub['id']}"
    user.patch(path, json={"mode": "approve"})
    for swap in range(2):  # the first time approved, the second time the sale is skipped
        to, back = ("xrpPct", "solPct") if swap == 0 else ("solPct", "xrpPct")
        user.patch(path, json={"settings": {back: 0, to: 50}})
        env.advance(minutes=1)
        assert engine_decides(env, "own-mix") == {"applied": 1, "dropped": 0}
        pending = user.get("/api/approvals?status=pending").json()
        [buy] = [a for a in pending if a["side"] == "buy"]
        sells = [a for a in pending if a["side"] == "sell"]
        assert buy["coin"] == to[:3].upper() and buy["usd"] > 490  # asked beside the sale that pays for it
        r = user.post(f"/api/approvals/{buy['id']}/approve")  # too early: it waits for the sale
        assert r.status_code == 400 and r.json()["error"]["message"] == (
            f"Approve the sale of {' and '.join(sorted(a['coin'] for a in sells))} first: this buy uses the cash it "
            "frees.")
        if swap == 1:
            break
        for a in sells:
            assert user.post(f"/api/approvals/{a['id']}/approve").status_code == 200
        assert user.post(f"/api/approvals/{buy['id']}/approve").status_code == 200
        sleeve = user.get("/api/subscriptions").json()[0]["sleeve"]
        assert set(sleeve["qty"]) == {"BTC", "XRP"} and sleeve["qty"]["XRP"] * 2 > 490
    for a in sells:
        user.post(f"/api/approvals/{a['id']}/skip")
    r = user.post(f"/api/approvals/{buy['id']}/approve")  # no sale, no cash: says so
    assert r.status_code == 400 and r.json()["error"]["message"].startswith("There's no cash in the strategy's pot")


def test_a_mix_saved_before_any_coins_gets_a_share_per_coin(env: Env, user: TestClient) -> None:
    assert own_mix.COINS == TRADE_COINS  # the mix offers every coin we trade
    subs = [subscribe(user, strategy="own-mix") for _ in range(2)]
    with env.session() as s:  # as saved before 2026-12-06: a crypto share split between BTC and ETH
        for sub, (crypto, split) in zip(subs, [(40, 60), (10, 25)], strict=True):
            row = s.get(Subscription, sub["id"])
            assert row is not None
            row.settings = {"cryptoSharePct": crypto, "btcSplitPct": split, "bandPct": 20}
        s.commit()
        subscriptions.refresh_defaults(s)  # at startup
    got = {x["id"]: x["settings"] for x in user.get("/api/subscriptions").json()}
    first, second = (got[x["id"]] for x in subs)
    assert (first["btcPct"], first["ethPct"], first["bandPct"], first["solPct"]) == (24, 16, 20, 0)
    assert (second["btcPct"], second["ethPct"]) == (2, 8)  # BTC rounded to a whole percent; crypto stays 10%
    assert "cryptoSharePct" not in first


def test_an_old_mix_whose_btc_part_is_rounded_does_not_trade_for_it(env: Env, user: TestClient) -> None:
    subs = [subscribe(user, strategy="own-mix") for _ in range(2)]
    old = [({"cryptoSharePct": 35, "btcSplitPct": 50}, {"BTC": 0.175, "ETH": 0.175}),  # BTC 17.5 -> 18
           ({"cryptoSharePct": 1, "btcSplitPct": 50}, {"BTC": 0.005, "ETH": 0.005})]  # BTC 0.5 -> 0: BTC is sold
    with env.session() as s:
        for sub, (settings, targets) in zip(subs, old, strict=True):
            row = s.get(Subscription, sub["id"])
            assert row is not None
            row.settings = settings | {"bandPct": 20}
            row.state = {"targets": targets, "prices": {"BTC": 50_000.0, "ETH": 2000.0}}
        s.commit()
        subscriptions.refresh_defaults(s)
        rows = [s.get(Subscription, x["id"]) for x in subs]
        assert [r.state["targets"] for r in rows if r is not None] == [{"BTC": 0.18, "ETH": 0.17},
                                                                      {"BTC": 0.005, "ETH": 0.005}]


def test_signals_size_each_sleeve_once_and_approvals_are_capped(env: Env, user: TestClient) -> None:
    other = env.device_client()
    user.post("/api/permission/grant")
    a = subscribe(user, strategy="dip-buy-btc")  # no bars yet: starts in cash
    b = subscribe(other, strategy="dip-buy-btc", mode="approve")
    custom = subscribe(user, strategy="dip-buy-btc", settings={"dropPct": 5})
    s1 = signal(env, "sig-1", 0.5)
    assert post_signals(env, s1) == {"accepted": 1, "duplicates": 0}
    assert post_signals(env, s1) == {"accepted": 0, "duplicates": 1}
    with env.session() as s:
        fills = s.scalars(select(Fill)).all()
        assert [(f.pool_key, f.usd_cents, f.source) for f in fills] == [(a["id"], 50_000, "strategy")]
    assert [x["usd"] for x in other.get("/api/approvals?status=pending").json()] == [500]
    # the sleeve grew before the OK: re-sized to 50% of the sleeve now, but never above what was asked
    other.patch(f"/api/subscriptions/{b['id']}", json={"allocationUsd": 2000})
    pending = other.get("/api/approvals?status=pending").json()[0]
    assert other.post(f"/api/approvals/{pending['id']}/approve").json()["fill"]["usd"] == 500
    env.advance(minutes=5)
    post_signals(env, signal(env, "sig-2", 0.25))  # A sells about half
    sleeve = next(s for s in user.get("/api/subscriptions").json() if s["id"] == a["id"])["sleeve"]
    assert 248 < sleeve["valueUsd"] - sleeve["cash"] < 251
    assert next(s for s in user.get("/api/subscriptions").json() if s["id"] == custom["id"])["sleeve"]["cash"] == 1000
    late = signal(env, "sig-old", 0.9, created=env.clock.now() - timedelta(minutes=20))
    assert post_signals(env, late)["accepted"] == 1 and kinds(user).count("trade") == 2  # too late: not traded
    assert env.client.post("/api/internal/signals", json={"signals": [s1]}).status_code == 401


def test_patch_and_stop_return_the_sleeve_without_selling(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant")
    sub = subscribe(user, strategy="dip-buy-btc")
    post_signals(env, signal(env, "sig-1", 0.5))
    r = user.patch(f"/api/subscriptions/{sub['id']}", json={"mode": "approve", "lossLimitPct": 10, "status": "paused",
                                                            "settings": {"dropPct": 5}})
    got = r.json()
    assert got["mode"] == "approve" and got["status"] == "paused" and got["customSettings"] is True
    assert user.patch(f"/api/subscriptions/{sub['id']}", json={"allocationUsd": 400}).json()["error"]["code"] == \
        "not_enough_cash"  # only $500 of it is cash, and nothing is sold
    assert user.patch(f"/api/subscriptions/{sub['id']}", json={"allocationUsd": 600}).json()["sleeve"]["cash"] == 100
    assert user.delete(f"/api/subscriptions/{sub['id']}").json() == {"ok": True}
    acc = user.get("/api/account").json()
    assert acc["sleeves"] == [] and acc["free"]["cash"] == 9500 and acc["free"]["qty"]["BTC"] == 0.00997
    assert user.get("/api/subscriptions").json() == []
    assert user.delete(f"/api/subscriptions/{sub['id']}").status_code == 404
    assert kinds(user)[:2] == ["subscription_stopped", "subscription_changed"]


def test_the_dip_buyer_buys_the_same_amount_on_every_dip_up_to_70_percent(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant")
    add_bars(env, {"BTC": 50_000})
    sub = subscribe(user, strategy="dip-buy-btc", settings={"buySharePct": 25})
    engine_decides(env, "dip-buy-btc")
    for price in (48_000, 47_500, 46_000, 44_000, 40_000):
        env.advance(minutes=5)
        env.set_price("BTC", price)
        add_bars(env, {"BTC": price})
        engine_decides(env, "dip-buy-btc")
    buys = [a["fill"]["usd"] for a in user.get("/api/activity").json() if a["kind"] == "trade"]
    assert [round(b, -1) for b in buys] == [200, 250, 250]  # newest first: the last one stops at $700 in all
    assert 295 < next(s for s in user.get("/api/subscriptions").json() if s["id"] == sub["id"])["sleeve"]["cash"] <= 300


def test_leaving_the_model_account_averages_the_buys_that_are_still_held(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant")
    sub = subscribe(user, strategy="dip-buy-btc")
    post_signals(env, signal(env, "sig-1", 0.2))
    env.advance(minutes=5)
    env.set_price("BTC", 40_000)
    post_signals(env, signal(env, "sig-2", 0.4))
    fills = [a["fill"] for a in user.get("/api/activity").json() if a["kind"] == "trade"]
    user.patch(f"/api/subscriptions/{sub['id']}", json={"settings": {"takeProfitPct": 5}})
    paid, held = sum(f["qty"] * f["price"] for f in fills), sum(f["qty"] for f in fills)
    with env.session() as s:
        row = s.get(Subscription, sub["id"])
        assert row is not None and row.state["entry_price"] == pytest.approx(paid / held)
        assert row.state["spent"] == pytest.approx(paid / 1000, abs=0.002)


def test_the_engine_rebalances_a_subscription_on_its_own_settings(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant")
    add_bars(env, {"BTC": 50_000, "ETH": 2000})
    sub = subscribe(user, settings={"cryptoSharePct": 60})  # 36% BTC, 24% ETH
    assert engine_decides(env) == {"applied": 1, "dropped": 0}  # the starting position
    assert engine_decides(env) == {"applied": 0, "dropped": 0}  # nothing drifted
    assert kinds(user).count("trade") == 2
    env.advance(minutes=5)
    env.set_price("BTC", 100_000)
    add_bars(env, {"BTC": 100_000, "ETH": 2000})
    assert engine_decides(env) == {"applied": 1, "dropped": 0}
    fills = [a["fill"] for a in user.get("/api/activity").json()[:2]]
    assert sorted(f["coin"] + f["side"] for f in fills) == ["BTCsell", "ETHbuy"]
    assert all("drifted" in f["why"] for f in fills)
    with env.session() as s:
        row = s.get(Subscription, sub["id"])
        assert row is not None and row.state["prices"]["BTC"] == 100_000


def test_a_setting_changed_while_holding_keeps_the_position(env: Env, user: TestClient) -> None:
    # Following the model account, nobody ran decide() for this subscription, so there is no state. Turning the
    # stop-loss on must not start over (sell the BTC, wait for a new fall): the position stays, measured from its buy.
    user.post("/api/permission/grant")
    add_bars(env, {"BTC": 50_000})
    sub = subscribe(user, strategy="dip-buy-btc")
    post_signals(env, signal(env, "sig-1", 0.5))
    held = user.get("/api/subscriptions").json()[0]["sleeve"]["qty"]["BTC"]
    last_buy = env.clock.now().timestamp()
    r = user.patch(f"/api/subscriptions/{sub['id']}", json={"settings": {"stopLossPct": 5}})
    assert r.json()["customSettings"] is True
    with env.session() as s:
        row = s.get(Subscription, sub["id"])
        assert row is not None and row.state == {"in_position": True, "entry_price": 50_000.0, "last_t": last_buy,
                                                 "spent": pytest.approx(0.5, abs=0.001)}
    env.advance(minutes=5)
    add_bars(env, {"BTC": 50_000})
    engine_decides(env, "dip-buy-btc")
    assert user.get("/api/subscriptions").json()[0]["sleeve"]["qty"]["BTC"] == held  # nothing sold
    # in cash while following: it waits for a fall, with no "starting position" trade or note
    other = env.device_client()
    other.post("/api/permission/grant")
    sub2 = subscribe(other, strategy="dip-buy-btc")
    other.patch(f"/api/subscriptions/{sub2['id']}", json={"settings": {"stopLossPct": 5}})
    before = kinds(other)
    engine_decides(env, "dip-buy-btc")
    assert kinds(other) == before
    with env.session() as s:
        row = s.get(Subscription, sub2["id"])
        assert row is not None and row.state["in_position"] is False
    env.advance(minutes=5)
    env.set_price("BTC", 47_000)  # 6% below the buy: the stop-loss the customer just set sells it
    add_bars(env, {"BTC": 47_000})
    engine_decides(env, "dip-buy-btc")
    last = user.get("/api/activity").json()[0]["fill"]
    assert last["side"] == "sell"
    assert last["why"] == "BTC fell 6.0% below the average buy price of $50,000, so the stop-loss sold it"
    assert user.get("/api/subscriptions").json()[0]["sleeve"]["qty"] == {}
    # a mix has no position to keep: its first own run rebalances to the new mix, as before
    mix = subscribe(other)
    other.patch(f"/api/subscriptions/{mix['id']}", json={"settings": {"cryptoSharePct": 60}})
    with env.session() as s:
        row = s.get(Subscription, mix["id"])
        assert row is not None and row.state == {}


def test_the_engine_gets_its_work_and_only_fresh_decisions_count(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant")
    add_bars(env, {"BTC": 50_000, "ETH": 2000})
    work = "/api/internal/strategies/steady-mix/work"
    assert env.client.get(work).status_code == 401
    assert env.client.get("/api/internal/strategies/nope/work", headers=ENGINE).status_code == 404
    subscribe(user)  # on the defaults: it follows the model account, so it is not the engine's to decide for
    subscribe(user, strategy="own-mix")  # another engine's
    paused = subscribe(user, settings={"cryptoSharePct": 50})
    user.patch(f"/api/subscriptions/{paused['id']}", json={"status": "paused"})
    sub = subscribe(user, settings={"cryptoSharePct": 60})
    jobs = env.client.get(work, headers=ENGINE).json()["subscriptions"]
    assert [(j["id"], j["settings"]["cryptoSharePct"], j["state"]) for j in jobs] == [(sub["id"], 60, {})]
    own = env.client.get("/api/internal/strategies/own-mix/work", headers=ENGINE).json()["subscriptions"]
    assert len(own) == 1 and own[0]["id"] != sub["id"]

    def post(decision: dict, code: int = 200) -> dict:  # type: ignore[type-arg]
        r = env.client.post("/api/internal/decisions", headers=ENGINE, json={"decisions": [decision]})
        assert r.status_code == code, r.text
        out: dict = r.json()  # type: ignore[type-arg]
        return out

    first = next(d for d in engine_decisions(env) if d["subscriptionId"] == sub["id"])
    assert post(first | {"targets": {"BTC": 0.8, "ETH": 0.8}}, 400)["error"]["code"] == "bad_targets"
    assert post(first | {"reason": None}, 400)["error"]["code"] == "no_reason"
    # the customer changes a setting while the decision is on its way: made from the old ones, it is dropped
    user.patch(f"/api/subscriptions/{sub['id']}", json={"settings": {"cryptoSharePct": 40, "bandPct": 20}})
    assert post(first) == {"applied": 0, "dropped": 1}
    assert kinds(user).count("trade") == 0
    fresh = next(d for d in engine_decisions(env) if d["subscriptionId"] == sub["id"])
    old = fresh | {"at": iso(env.clock.now() - timedelta(minutes=16))}  # too old to trade on, like a signal
    assert post(old) == {"applied": 0, "dropped": 1}
    assert post(fresh | {"subscriptionId": "nope"}) == {"applied": 0, "dropped": 1}
    assert post(fresh) == {"applied": 1, "dropped": 0}
    assert post(fresh) == {"applied": 0, "dropped": 1}  # sent twice: the state moved on, so the second is dropped
    fills = [a["fill"] for a in user.get("/api/activity").json() if a["kind"] == "trade"]
    assert sorted((f["coin"], round(f["usd"])) for f in fills) == [("BTC", 240), ("ETH", 160)]
    assert all(f["why"] == "Starting position: 24% BTC, 16% ETH, 60% cash" for f in fills)
    # a decision that only moves the state on is kept without a trade
    job = env.client.get(work, headers=ENGINE).json()["subscriptions"][0]
    note = {"subscriptionId": sub["id"], "rev": job["rev"], "state": job["state"] | {"seen": 1},
            "at": iso(env.clock.now())}
    assert post(note) == {"applied": 1, "dropped": 0}
    assert env.client.get(work, headers=ENGINE).json()["subscriptions"][0]["state"]["seen"] == 1
    assert kinds(user).count("trade") == 2
    # paused: not the engine's to decide for, and a decision on its way is dropped
    job = env.client.get(work, headers=ENGINE).json()["subscriptions"][0]
    user.patch(f"/api/subscriptions/{sub['id']}", json={"status": "paused"})
    assert env.client.get(work, headers=ENGINE).json()["subscriptions"] == []
    assert post(note | {"rev": job["rev"]}) == {"applied": 0, "dropped": 1}


def test_on_the_defaults_before_the_engine_reports_it_waits_in_cash_for_its_signals(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant")
    add_bars(env, {"BTC": 50_000, "ETH": 2000})  # the API has prices, and still decides nothing itself
    sub = subscribe(user)
    assert sub["customSettings"] is False and sub["sleeve"]["cash"] == 1000 and kinds(user).count("trade") == 0
    assert env.client.get("/api/internal/strategies/steady-mix/work", headers=ENGINE).json() == {"subscriptions": []}
    post_signals(env, signal(env, "sig-1", 0.24, strategy="steady-mix"))
    assert kinds(user).count("trade") == 1


def test_followers_of_the_model_account_show_todays_defaults(env: Env, user: TestClient) -> None:
    # The dip buyer's stop-loss default went from 3% to off. A subscription made before that follows the model
    # account, which now runs with it off, so at startup its stored settings say so too.
    follower = subscribe(user, strategy="dip-buy-btc")
    custom = subscribe(user, strategy="dip-buy-btc", settings={"stopLossPct": 3})
    stopped = subscribe(user, strategy="dip-buy-btc")
    user.delete(f"/api/subscriptions/{stopped['id']}")
    old = follower["settings"] | {"stopLossPct": 3}
    with env.session() as s:
        for sub_id in (follower["id"], stopped["id"]):
            row = s.get(Subscription, sub_id)
            assert row is not None and row.custom_settings is False
            row.settings = old
        s.commit()
        subscriptions.refresh_defaults(s)
    with env.session() as s:
        after = {i: s.get(Subscription, i) for i in (follower["id"], custom["id"], stopped["id"])}
        assert after[follower["id"]].settings["stopLossPct"] == 0  # type: ignore[union-attr]
        assert after[custom["id"]].settings["stopLossPct"] == 3  # type: ignore[union-attr]
        assert after[custom["id"]].custom_settings is True  # type: ignore[union-attr]
        assert after[stopped["id"]].settings["stopLossPct"] == 3  # type: ignore[union-attr]  # history, left alone


def test_subscription_loss_limit_pauses_it(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant")
    sub = subscribe(user, strategy="dip-buy-btc", lossLimitPct=10)
    post_signals(env, signal(env, "sig-1", 0.5))
    scheduler.run_job("subscription_loss_limits", env.clock.now())
    env.set_price("BTC", 40_000)  # the sleeve falls about 10%
    scheduler.run_job("subscription_loss_limits", env.clock.now())
    got = user.get("/api/subscriptions").json()[0]
    assert got["status"] == "paused" and "loss limit of 10%" in got["pausedReason"]
    assert user.get("/api/inbox").json()[0]["kind"] == "loss_limit"
    post_signals(env, signal(env, "sig-2", 0.0, price=40_000))  # paused: not traded
    assert user.get("/api/subscriptions").json()[0]["sleeve"]["qty"]["BTC"] > 0
    got = user.patch(f"/api/subscriptions/{sub['id']}", json={"status": "active"}).json()
    assert got["status"] == "active" and got["pausedReason"] is None


def test_halted_strategy_cannot_start_or_trade(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant")
    subscribe(user, strategy="dip-buy-btc")
    assert env.client.post("/api/admin/strategies/dip-buy-btc/halt", json={"halted": True}, headers=ADMIN).json() == \
        {"ok": True}
    assert env.client.get("/api/strategies/dip-buy-btc").json()["halted"] is True
    r = user.post("/api/subscriptions", json={"strategy": "dip-buy-btc", "allocationUsd": 100, "mode": "auto"})
    assert r.json()["error"]["code"] == "strategy_halted"
    post_signals(env, signal(env, "sig-1", 0.5))
    assert kinds(user)[0] == "blocked"
    with env.session() as s:
        assert {m.kind for m in s.scalars(select(InboxMessage))} >= {"strategy_halted", "blocked"}


def test_dev_test_signal_and_tokens(env: Env, user: TestClient) -> None:
    other = env.device_client()
    for u in (user, other):
        u.post("/api/permission/grant")
        subscribe(u, strategy="dip-buy-btc")
    body = {"strategy": "dip-buy-btc", "coin": "BTC", "targetShare": 0.3, "reason": "Not signed in."}
    assert env.client.post("/api/dev/test-signal", json=body).status_code == 401  # signed out: nothing at all
    r = user.post("/api/dev/test-signal", json=body | {"reason": None})
    assert r.json() == {"accepted": 1}
    fill = user.get("/api/activity").json()[0]["fill"]
    assert fill["source"] == "dev" and fill["usd"] == 300
    assert "trade" not in kinds(other)  # only the caller's own subscriptions
    assert user.post("/api/dev/finish-transfers").json()["transfers"] == []
    set_settings(replace(get_settings(), dev_tools=False, engine_token=""))
    assert env.client.post("/api/dev/test-signal", json={}).json()["error"]["code"] == "turned_off"
    assert env.client.post("/api/internal/signals", json={"signals": []}, headers=ENGINE).status_code == 403
