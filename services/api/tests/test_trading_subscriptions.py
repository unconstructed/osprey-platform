"""Strategies catalog, subscriptions (starting position in both modes, sleeves, stop), engine signals fan-out, the
custom-settings runner, a subscription's loss limit, halted strategies."""

import json
from dataclasses import replace
from datetime import timedelta

from conftest import Env, save_fixture
from fastapi.testclient import TestClient
from sqlalchemy import select
from test_trading_risk import ADMIN, ENGINE, kinds, post_signals, signal

from osprey_api import scheduler
from osprey_api.config import get_settings, set_settings
from osprey_api.models import Fill, InboxMessage, Subscription, iso
from osprey_api.prices import Candle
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
        "default": 40, "min": 5, "max": 80}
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


def test_custom_settings_start_with_own_decide_in_approve_mode(env: Env, user: TestClient) -> None:
    add_bars(env, {"BTC": 50_000, "ETH": 2000})
    sub = subscribe(user, mode="approve", settings={"cryptoSharePct": 60})
    assert sub["customSettings"] is True and sub["settings"]["cryptoSharePct"] == 60
    assert sub["sleeve"]["cash"] == 1000  # waiting for the user's OK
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


def test_above_level_needs_confirm_and_bad_requests(env: Env, user: TestClient) -> None:
    def err(**body: object) -> str:
        r = user.post("/api/subscriptions", json={"strategy": "momentum-bold", "allocationUsd": 100,
                                                  "mode": "approve", "confirmAboveLevel": True} | body)
        assert r.status_code == 400, r.text
        return str(r.json()["error"]["code"])

    assert err(confirmAboveLevel=False) == "confirm_needed"
    assert err(allocationUsd=5) == "too_small"
    assert err(allocationUsd=20_000) == "not_enough_cash"
    assert err(settings={"topK": 9}) == "bad_settings"
    assert err(lossLimitPct=96) == "bad_loss_limit" and err(lossLimitPct=0.5) == "bad_loss_limit"
    assert err(strategy="nope") == "unknown_strategy"
    assert subscribe(user, strategy="momentum-bold", confirmAboveLevel=True)["lossLimitPct"] == 60


def test_your_own_mix_takes_its_level_from_the_mix(env: Env, user: TestClient) -> None:
    add_bars(env, {"BTC": 50_000, "ETH": 2000})
    user.post("/api/permission/grant")

    def post(**body: object) -> dict:  # type: ignore[type-arg]
        r = user.post("/api/subscriptions", json={"strategy": "own-mix", "allocationUsd": 1000, "mode": "auto"} | body)
        assert r.status_code == 400, r.text
        out: dict = r.json()["error"]  # type: ignore[type-arg]
        return out

    e = post(settings={"cryptoSharePct": 100, "btcSplitPct": 100})
    assert e["code"] == "bad_settings" and e["message"].startswith("No risk level allows 100% BTC.")
    e = post(settings={"cryptoSharePct": 80, "btcSplitPct": 80})  # 64% BTC, 16% ETH, 20% cash: Balanced
    assert e["code"] == "confirm_needed" and e["message"].startswith("This mix is at the Balanced level, above your "
                                                                     "Steady level")
    # a typed loss limit may be above the level's budget (Balanced: 45, our recommendation)
    sub = subscribe(user, strategy="own-mix", settings={"cryptoSharePct": 80, "btcSplitPct": 80}, lossLimitPct=47.5,
                    confirmAboveLevel=True)
    assert sub["customSettings"] is True and sub["lossLimitPct"] == 47.5
    assert 637 < sub["sleeve"]["qty"]["BTC"] * 50_000 < 640  # Balanced's 70% cap, not Steady's 60%, applies
    acts = user.get("/api/activity").json()
    assert acts[2]["detail"].endswith("Your own mix, not one of ours.")

    path = f"/api/subscriptions/{sub['id']}"
    assert user.patch(path, json={"settings": {"cryptoSharePct": 95}}).json()["error"]["code"] == "bad_settings"
    got = user.patch(path, json={"settings": {"cryptoSharePct": 40}}).json()  # 32% BTC, 8% ETH: Steady
    assert got["lossLimitPct"] == 47.5 and got["settings"]["cryptoSharePct"] == 40  # the typed limit is kept
    assert user.get("/api/activity").json()[0]["detail"] == "Settings changed."
    assert user.patch(path, json={"settings": {"cryptoSharePct": 80}}).json()["error"]["code"] == "confirm_needed"
    assert user.patch(path, json={"settings": {"cryptoSharePct": 80}, "confirmAboveLevel": True}).status_code == 200
    r = env.client.post("/api/internal/signals", headers=ENGINE,
                        json={"signals": [signal(env, "own-1", 0.5, strategy="own-mix")]})
    assert r.status_code == 404  # the engine never runs your own mix


def test_signals_size_each_sleeve_once_and_approvals_are_capped(env: Env, user: TestClient) -> None:
    other = env.device_client()
    user.post("/api/permission/grant")
    a = subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True)  # no bars yet: starts in cash
    b = subscribe(other, strategy="dip-buy-btc", confirmAboveLevel=True, mode="approve")
    custom = subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True, settings={"dropPct": 5})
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
    sub = subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True)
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


def test_custom_settings_runner_rebalances_on_its_own_candles(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant")
    add_bars(env, {"BTC": 50_000, "ETH": 2000})
    sub = subscribe(user, settings={"cryptoSharePct": 60})  # 36% BTC, 24% ETH
    scheduler.run_job("strategy_runs", env.clock.now())  # nothing drifted
    assert kinds(user).count("trade") == 2
    env.advance(minutes=5)
    env.set_price("BTC", 100_000)
    add_bars(env, {"BTC": 100_000, "ETH": 2000})
    scheduler.run_job("strategy_runs", env.clock.now())
    fills = [a["fill"] for a in user.get("/api/activity").json()[:2]]
    assert sorted(f["coin"] + f["side"] for f in fills) == ["BTCsell", "ETHbuy"]
    assert all("drifted" in f["why"] for f in fills)
    with env.session() as s:
        row = s.get(Subscription, sub["id"])
        assert row is not None and row.state["prices"]["BTC"] == 100_000


def test_a_setting_changed_while_holding_keeps_the_position(env: Env, user: TestClient) -> None:
    # Following the model account, the API never ran decide(), so there is no state. Turning the stop-loss on must
    # not start over (sell the BTC, wait for a new fall): the position stays, measured from its buy.
    user.post("/api/permission/grant")
    add_bars(env, {"BTC": 50_000})
    sub = subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True)
    post_signals(env, signal(env, "sig-1", 0.5))
    held = user.get("/api/subscriptions").json()[0]["sleeve"]["qty"]["BTC"]
    r = user.patch(f"/api/subscriptions/{sub['id']}", json={"settings": {"stopLossPct": 5}})
    assert r.json()["customSettings"] is True
    with env.session() as s:
        row = s.get(Subscription, sub["id"])
        assert row is not None and row.state == {"in_position": True, "entry_price": 50_000.0, "exit_t": None}
    env.advance(minutes=5)
    add_bars(env, {"BTC": 50_000})
    scheduler.run_job("strategy_runs", env.clock.now())
    assert user.get("/api/subscriptions").json()[0]["sleeve"]["qty"]["BTC"] == held  # nothing sold
    # in cash while following: it waits for a fall, with no "starting position" trade or note
    other = env.device_client()
    other.post("/api/permission/grant")
    sub2 = subscribe(other, strategy="dip-buy-btc", confirmAboveLevel=True)
    other.patch(f"/api/subscriptions/{sub2['id']}", json={"settings": {"stopLossPct": 5}})
    before = kinds(other)
    scheduler.run_job("strategy_runs", env.clock.now())
    assert kinds(other) == before
    with env.session() as s:
        row = s.get(Subscription, sub2["id"])
        assert row is not None and row.state["in_position"] is False
    env.advance(minutes=5)
    env.set_price("BTC", 47_000)  # 6% below the buy: the stop-loss the customer just set sells it
    add_bars(env, {"BTC": 47_000})
    scheduler.run_job("strategy_runs", env.clock.now())
    last = user.get("/api/activity").json()[0]["fill"]
    assert last["side"] == "sell" and last["why"] == "BTC fell 6.0% since the buy at $50,000, so the stop-loss sold it"
    assert user.get("/api/subscriptions").json()[0]["sleeve"]["qty"] == {}
    # a mix has no position to keep: its first own run rebalances to the new mix, as before
    mix = subscribe(other)
    other.patch(f"/api/subscriptions/{mix['id']}", json={"settings": {"cryptoSharePct": 60}})
    with env.session() as s:
        row = s.get(Subscription, mix["id"])
        assert row is not None and row.state == {}


def test_followers_of_the_model_account_show_todays_defaults(env: Env, user: TestClient) -> None:
    # The dip buyer's stop-loss default went from 3% to off. A subscription made before that follows the model
    # account, which now runs with it off, so at startup its stored settings say so too.
    follower = subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True)
    custom = subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True, settings={"stopLossPct": 3})
    stopped = subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True)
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
    sub = subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True, lossLimitPct=10)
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
    subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True)
    assert env.client.post("/api/admin/strategies/dip-buy-btc/halt", json={"halted": True}, headers=ADMIN).json() == \
        {"ok": True}
    assert env.client.get("/api/strategies/dip-buy-btc").json()["halted"] is True
    r = user.post("/api/subscriptions", json={"strategy": "dip-buy-btc", "allocationUsd": 100, "mode": "auto",
                                              "confirmAboveLevel": True})
    assert r.json()["error"]["code"] == "strategy_halted"
    post_signals(env, signal(env, "sig-1", 0.5))
    assert kinds(user)[0] == "blocked"
    with env.session() as s:
        assert {m.kind for m in s.scalars(select(InboxMessage))} >= {"strategy_halted", "blocked"}


def test_dev_test_signal_and_tokens(env: Env, user: TestClient) -> None:
    other = env.device_client()
    for u in (user, other):
        u.post("/api/permission/grant")
        subscribe(u, strategy="dip-buy-btc", confirmAboveLevel=True)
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
