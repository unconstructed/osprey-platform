"""Rules: validation, the dip ladder (cap and reset), price drops in a window (and the 30-day cap), lots with
stop-loss and take-profit, sells capped by the free pool, Approve mode, one try a day for trades not made."""

from datetime import timedelta
from typing import Any

from conftest import Env, save_fixture
from fastapi.testclient import TestClient
from test_trading_risk import kinds

from osprey_api import scheduler
from osprey_api.prices import Candle

DIP = {"coin": "BTC", "dropPct": 5, "lookbackDays": 1, "buyPctOfCash": 10, "furtherDropPct": 5, "maxPctOfCash": 25,
       "stopLossPct": 30}
DROP = {"coin": "ETH", "usd": 100, "dropPct": 5, "windowHours": 6, "maxRunsPer30d": 2, "stopLossPct": 30}


def bar(env: Env, coin: str, high: float, ago: timedelta) -> None:
    """A closed 5-minute bar with this high, starting `ago` before now."""
    t = int((env.clock.now() - ago).timestamp()) // 300 * 300
    env.prices.add_candles(coin, [Candle(t, high, high, high, high)])


def make_rule(user: TestClient, template: str, params: dict[str, Any], mode: str = "auto") -> dict[str, Any]:
    r = user.post("/api/rules", json={"template": template, "params": params, "mode": mode})
    assert r.status_code == 200, r.text
    out: dict[str, Any] = r.json()
    return out


def run(env: Env, price: float | None = None, coin: str = "BTC", minutes: float = 1) -> None:
    env.advance(minutes=minutes)
    if price is not None:
        env.set_price(coin, price)
    scheduler.run_job("rules", env.clock.now())


def fills(user: TestClient) -> list[dict[str, Any]]:
    return [a["fill"] for a in user.get("/api/activity").json() if a["kind"] == "trade"][::-1]  # oldest first


def rule_now(user: TestClient) -> dict[str, Any]:
    out: dict[str, Any] = user.get("/api/rules").json()[0]
    return out


def test_validation_has_plain_messages(env: Env, user: TestClient) -> None:
    def err(template: str, params: dict[str, Any]) -> str:
        r = user.post("/api/rules", json={"template": template, "params": params, "mode": "auto"})
        assert r.status_code == 400, r.text
        out: str = r.json()["error"]["message"]
        return out

    no_stop = {k: v for k, v in DIP.items() if k != "stopLossPct"}
    assert err("buy_the_dip", no_stop).startswith("Every rule needs a stop-loss")
    assert err("price_drop", DROP | {"stopLossPct": None}).startswith("Every rule needs a stop-loss")
    assert err("buy_the_dip", DIP | {"dropPct": 80}) == "Pick how far it must fall from its high from 1% to 50%."
    assert err("buy_the_dip", DIP | {"lookbackDays": 2.5}).endswith("as a whole number.")
    assert err("buy_the_dip", DIP | {"maxPctOfCash": 5}) == ("The most this rule may use must be at least the size "
                                                             "of one buy.")
    assert err("price_drop", DROP | {"usd": 0}) == "Pick the amount to buy from $1 to $10,000,000."
    assert err("price_drop", DROP | {"coin": "XYZ"}) == "Pick a coin for this rule."  # any coin we trade is fine
    assert err("price_drop", DROP | {"windowHours": None}) == "Please pick the time window."
    assert err("price_drop", DROP | {"lookbackDays": 3}) == "This rule doesn't have a setting called lookbackDays."
    assert err("sell_the_rip", DROP) == "Pick a rule: Buy the dip or Price drop."
    templates = user.get("/api/rules/templates").json()
    assert [t["template"] for t in templates] == ["buy_the_dip", "price_drop"] and all(t["placeholder"]
                                                                                      for t in templates)

    rule = make_rule(user, "price_drop", DROP | {"takeProfitPct": 8}, mode="approve")
    assert rule["name"] == "Buy ETH after a 5% drop" and rule["status"] == "active" and rule["lots"] == []
    assert rule["params"]["takeProfitPct"] == 8
    patched = user.patch(f"/api/rules/{rule['id']}", json={"params": {"takeProfitPct": None, "dropPct": 8},
                                                            "name": "My ETH rule", "status": "paused"}).json()
    assert "takeProfitPct" not in patched["params"] and patched["params"]["dropPct"] == 8
    assert patched["name"] == "My ETH rule" and patched["status"] == "paused"
    r = user.patch(f"/api/rules/{rule['id']}", json={"template": "buy_the_dip"})
    assert r.json()["error"]["code"] == "template_fixed"
    assert user.delete(f"/api/rules/{rule['id']}").json() == {"ok": True}
    assert user.get("/api/rules").json() == []
    assert kinds(user) == ["rule_changed"] * 3


def test_dip_ladder_buys_each_step_up_to_its_cap_and_resets_on_a_new_high(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant")
    bar(env, "BTC", 50_000, timedelta(hours=3))
    bar(env, "BTC", 60_000, timedelta(days=2))  # older than the 1-day lookback: ignored
    rule = make_rule(user, "buy_the_dip", DIP)
    run(env, 48_000)  # 4% down: not yet
    assert fills(user) == []
    run(env, 47_400)  # 5.2% down: buy 10% of the cash it started with
    run(env, 47_000)  # still the first step
    f = fills(user)
    assert [x["usd"] for x in f] == [1000]
    assert f[0]["why"] == 'Your rule "Buy the BTC dip": BTC is 5.2% below its 1-day high of $50,000.00.'
    assert f[0]["ruleId"] == rule["id"] and f[0]["source"] == "rule"
    assert len(rule_now(user)["lots"]) == 1 and rule_now(user)["lastRunAt"] is not None
    run(env, 44_900)  # 10.2%: the second step
    run(env, 42_400)  # 15.2%: the third step, cut to what is left of the 25% cap
    run(env, 39_000)  # the cap is used up
    f = fills(user)
    assert [x["usd"] for x in f] == [1000, 1000, 500]
    assert f[1]["why"].endswith("(buy 2 of this dip).")
    assert [lot["buyPrice"] for lot in rule_now(user)["lots"]] == [47_400, 44_900, 42_400]
    bar(env, "BTC", 50_100, timedelta(minutes=10))
    run(env, 50_100)  # a new high: the dip resets
    run(env, 47_500)  # 5.2% below the new high: a new dip, sized on today's cash
    f = fills(user)
    assert len(f) == 4 and f[3]["usd"] == 750 and "1-day high of $50,100.00" in f[3]["why"]
    save_fixture("rules", user.get("/api/rules").json())


def test_price_drop_counts_falls_within_the_window_from_after_its_last_buy(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant")
    bar(env, "ETH", 2_200, timedelta(hours=8))  # outside the 6-hour window
    bar(env, "ETH", 2_000, timedelta(hours=1))
    make_rule(user, "price_drop", DROP)
    run(env, 2_000, "ETH")
    assert fills(user) == []
    run(env, 1_890, "ETH")
    run(env, 1_890, "ETH")  # the same fall doesn't buy twice
    f = fills(user)
    assert len(f) == 1 and f[0]["usd"] == 100 and f[0]["why"] == ('Your rule "Buy ETH after a 5% drop": ETH fell '
                                                                   '5.5% within 6 hours.')
    run(env, None, minutes=10)
    bar(env, "ETH", 1_990, timedelta(minutes=5))  # a new high after the buy
    run(env, 1_880, "ETH")
    assert len(fills(user)) == 2
    run(env, None, minutes=10)
    bar(env, "ETH", 1_990, timedelta(minutes=5))
    run(env, 1_880, "ETH")
    assert len(fills(user)) == 2  # at most 2 in 30 days


def test_lots_sell_on_take_profit_and_stop_loss_capped_by_the_free_pool(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant")
    bar(env, "BTC", 50_000, timedelta(hours=1))
    params = {"coin": "BTC", "usd": 1000, "dropPct": 5, "windowHours": 24, "maxRunsPer30d": 5, "stopLossPct": 10,
              "takeProfitPct": 8}
    make_rule(user, "price_drop", params)
    run(env, 47_500)
    assert len(rule_now(user)["lots"]) == 1
    run(env, 51_000)  # 7.4% up: not yet
    run(env, 51_400)  # 8.2% up: take-profit
    f = fills(user)
    assert [x["side"] for x in f] == ["buy", "sell"] and f[1]["qty"] == f[0]["qty"]
    assert "take-profit. BTC is 8.2% above the $47,500.00 it was bought at" in f[1]["why"]
    assert rule_now(user)["lots"] == [] and user.get("/api/account").json()["free"]["qty"] == {}

    run(env, None, minutes=10)
    bar(env, "BTC", 50_000, timedelta(0))  # a high after the last buy
    run(env, 47_500)  # a second buy
    lot = rule_now(user)["lots"][0]
    assert user.post("/api/trades", json={"coin": "BTC", "side": "sell", "usd": 500}).status_code == 200
    left = user.get("/api/account").json()["free"]["qty"]["BTC"]
    assert 0 < left < lot["qty"]
    run(env, 42_700)  # 10.1% down: stop-loss sells only what the free pool still holds
    f = fills(user)
    assert f[-1]["side"] == "sell" and f[-1]["qty"] == left and "stop-loss" in f[-1]["why"]
    assert rule_now(user)["lots"] == [] and user.get("/api/account").json()["free"]["qty"] == {}


def test_approve_mode_waits_and_the_lot_opens_when_approved(env: Env, user: TestClient) -> None:
    bar(env, "ETH", 2_000, timedelta(hours=1))
    make_rule(user, "price_drop", DROP, mode="approve")
    run(env, 1_890, "ETH")
    run(env, 1_880, "ETH")  # no second approval while one waits
    pending = user.get("/api/approvals?status=pending").json()
    assert len(pending) == 1 and pending[0]["source"] == "rule"
    assert pending[0]["sourceName"] == "Buy ETH after a 5% drop"
    assert user.post(f"/api/approvals/{pending[0]['id']}/approve").status_code == 200
    run(env)
    lots = rule_now(user)["lots"]
    assert len(lots) == 1 and lots[0]["buyPrice"] == 1_880


def test_a_blocked_trade_is_tried_again_the_next_day(env: Env, user: TestClient) -> None:
    bar(env, "ETH", 2_000, timedelta(hours=1))
    make_rule(user, "price_drop", DROP)  # Auto, but no auto-trading permission
    run(env, 1_890, "ETH")
    run(env, 1_890, "ETH")
    assert kinds(user).count("blocked") == 1
    assert sum(m["kind"] == "blocked" for m in user.get("/api/inbox").json()) == 1
    env.clock.set(env.clock.now().replace(hour=1) + timedelta(days=1))
    bar(env, "ETH", 2_000, timedelta(hours=1))
    run(env, 1_890, "ETH")
    assert kinds(user).count("blocked") == 2
    user.post("/api/permission/grant")
    run(env, 1_890, "ETH")
    assert kinds(user).count("blocked") == 2 and fills(user) == []  # once a day
