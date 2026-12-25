"""Rules: validation, the dip ladder (cap and reset), price drops in a window (and the 30-day cap), lots with
stop-loss and take-profit, sells capped by the free pool, Approve mode, one try a day for trades not made, and
rules for several coins (each coin on its own; rules from before coin lists still run)."""

from datetime import timedelta
from typing import Any

import pytest
from conftest import Env, save_fixture
from fastapi.testclient import TestClient
from sqlalchemy import select
from test_trading_risk import kinds

from osprey_api import scheduler
from osprey_api.freepool import rules
from osprey_api.models import Account, Approval, Permission, Rule
from osprey_api.prices import Candle
from osprey_api.trading.intent import TradeIntent
from osprey_api.trading.router import submit

DIP = {"coin": "BTC", "dropPct": 5, "lookbackDays": 1, "buyPctOfCash": 10, "furtherDropPct": 5, "maxPctOfCash": 25,
       "stopLossPct": 30}
DROP = {"coin": "ETH", "usd": 100, "dropPct": 5, "windowHours": 6, "maxRunsPer30d": 2, "stopLossPct": 30}


def bar(env: Env, coin: str, high: float, ago: timedelta) -> None:
    """A closed 5-minute bar with this high, starting `ago` before now."""
    t = int((env.clock.now() - ago).timestamp()) // 300 * 300
    env.prices.add_candles(coin, [Candle(t, high, high, high, high)])


def body(template: str, params: dict[str, Any], mode: str = "auto") -> dict[str, Any]:
    """A new rule's request. For short, `params` may hold its coins: "coin" (one) or "coins" (a list)."""
    coins = params.get("coins", [params.get("coin")])
    return {"template": template, "coins": coins, "mode": mode,
            "params": {k: v for k, v in params.items() if k not in ("coin", "coins")}}


def make_rule(user: TestClient, template: str, params: dict[str, Any], mode: str = "auto") -> dict[str, Any]:
    r = user.post("/api/rules", json=body(template, params, mode))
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
        r = user.post("/api/rules", json=body(template, params))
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
    assert err("price_drop", DROP | {"coin": "XYZ"}) == "Pick only coins we trade for this rule."  # any we trade
    assert err("price_drop", DROP | {"coins": ["ETH", "USDC"]}) == "Pick only coins we trade for this rule."
    assert err("price_drop", DROP | {"coins": []}) == "Pick at least one coin for this rule."
    no_coins = user.post("/api/rules", json={"template": "price_drop", "params": DROP, "mode": "auto"})
    assert no_coins.json()["error"]["message"] == "This rule doesn't have a setting called coin."
    assert err("price_drop", DROP | {"windowHours": None}) == "Please pick the time window."
    assert err("price_drop", DROP | {"lookbackDays": 3}) == "This rule doesn't have a setting called lookbackDays."
    assert err("sell_the_rip", DROP) == ("Pick a rule: Buy the dip, Price drop, Buy at a price, Take profit or "
                                         "Trailing stop.")
    templates = user.get("/api/rules/templates").json()
    assert [(t["template"], t["buys"], t["oneCoin"]) for t in templates] == [
        ("buy_the_dip", True, False), ("price_drop", True, False), ("buy_at_price", True, True),
        ("take_profit", False, False), ("trailing_stop", False, False)] and all(t["placeholder"] for t in templates)

    rule = make_rule(user, "price_drop", DROP | {"takeProfitPct": 8}, mode="approve")
    assert rule["name"] == "Buy ETH after a 5% drop" and rule["status"] == "active" and rule["lots"] == []
    assert rule["params"]["takeProfitPct"] == 8 and rule["coins"] == ["ETH"] and "coin" not in rule["params"]
    patched = user.patch(f"/api/rules/{rule['id']}", json={"params": {"takeProfitPct": None, "dropPct": 8},
                                                            "name": "My ETH rule", "status": "paused"}).json()
    assert "takeProfitPct" not in patched["params"] and patched["params"]["dropPct"] == 8
    assert patched["name"] == "My ETH rule" and patched["status"] == "paused"
    patched = user.patch(f"/api/rules/{rule['id']}", json={"coins": ["SOL", "ETH", "ETH"]}).json()
    assert patched["coins"] == ["ETH", "SOL"] and patched["params"]["dropPct"] == 8  # our order, once each
    assert patched["name"] == "My ETH rule"  # the customer's own name stays
    dip = make_rule(user, "buy_the_dip", DIP)
    patched = user.patch(f"/api/rules/{dip['id']}", json={"coins": ["BTC", "SOL"]}).json()
    assert patched["name"] == "Buy the BTC and SOL dip"  # ours follows the coins
    user.delete(f"/api/rules/{dip['id']}")
    assert user.patch(f"/api/rules/{rule['id']}", json={"coins": []}).json()["error"]["code"] == "unknown_coin"
    more = [make_rule(user, t, p | {"coins": c}) for t, p, c in [
        ("buy_the_dip", DIP, ["ETH", "BTC"]), ("price_drop", DROP, ["BTC", "ETH", "SOL"]),
        ("buy_the_dip", DIP, ["BTC", "ETH", "SOL", "XRP"]), ("price_drop", DROP, ["BTC", "ETH", "SOL", "XRP"])]]
    assert [r["name"] for r in more] == ["Buy the BTC and ETH dip", "Buy BTC, ETH and SOL after a 5% drop",
                                         "Buy the dip in 4 coins", "Buy any of 4 coins after a 5% drop"]
    for r in more:
        user.delete(f"/api/rules/{r['id']}")
    r = user.patch(f"/api/rules/{rule['id']}", json={"template": "buy_the_dip"})
    assert r.json()["error"]["code"] == "template_fixed"
    assert user.delete(f"/api/rules/{rule['id']}").json() == {"ok": True}
    assert user.get("/api/rules").json() == []
    assert kinds(user) == ["rule_changed"] * 15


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


def test_buy_the_dip_sells_all_it_bought_at_once_from_the_average_paid(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant")
    bar(env, "BTC", 50_000, timedelta(hours=3))
    make_rule(user, "buy_the_dip", DIP | {"stopLossPct": 10, "takeProfitPct": 8})
    run(env, 47_500)
    run(env, 45_000)  # two buys of $1,000: $46,216.22 paid a coin on average
    run(env, 49_300)  # 9.6% above the second buy, 6.7% above the average: nothing
    assert [x["side"] for x in fills(user)] == ["buy", "buy"]
    run(env, 49_950)  # 8.1% above the average, still under the dip's high
    f = fills(user)
    assert [x["side"] for x in f] == ["buy", "buy", "sell"]
    assert f[2]["qty"] == pytest.approx(f[0]["qty"] + f[1]["qty"], abs=1e-12)
    assert f[2]["why"] == ('Your rule "Buy the BTC dip": take-profit. BTC is 8.1% above the $46,216.22 average paid.')
    assert rule_now(user)["lots"] == [] and user.get("/api/account").json()["free"]["qty"] == {}
    run(env, 42_500)  # the same dip's third step: a take-profit doesn't end it
    assert [x["usd"] for x in fills(user)[3:]] == [500]


def test_a_stop_loss_ends_buy_the_dips_buying_until_a_new_high(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant")
    bar(env, "BTC", 50_000, timedelta(hours=3))
    make_rule(user, "buy_the_dip", DIP | {"stopLossPct": 6})
    run(env, 47_500)
    run(env, 44_600)  # 6.1% below the buy: sold, though 10.8% below the high is also the second step
    f = fills(user)
    assert [x["side"] for x in f] == ["buy", "sell"]
    assert f[1]["why"].endswith("stop-loss. BTC is 6.1% below the $47,500.00 it was bought at.")
    run(env, 44_600)
    run(env, 42_000)  # further steps of the same dip: no more buys
    assert len(fills(user)) == 2
    run(env, 50_100)  # a new high ends the dip
    run(env, 47_500)
    assert [x["side"] for x in fills(user)] == ["buy", "sell", "buy"]


def test_an_approved_stop_loss_sells_every_lot_and_ends_the_dip(env: Env, user: TestClient) -> None:
    bar(env, "BTC", 50_000, timedelta(hours=3))
    rule = make_rule(user, "buy_the_dip", DIP | {"stopLossPct": 10}, mode="approve")

    def approve() -> None:
        [a] = user.get("/api/approvals?status=pending").json()
        assert user.post(f"/api/approvals/{a['id']}/approve").status_code == 200
        run(env)

    for price in (47_500, 45_000):
        run(env, price)
        approve()
    bought = [x["qty"] for x in fills(user)]
    assert len(rule_now(user)["lots"]) == 2
    run(env, 41_500)  # 10.2% below the average paid
    [ask] = user.get("/api/approvals?status=pending").json()
    assert ask["why"] == 'Your rule "Buy the BTC dip": stop-loss. BTC is 10.2% below the $46,216.22 average paid.'
    approve()
    f = fills(user)
    assert f[-1]["side"] == "sell" and f[-1]["qty"] == pytest.approx(sum(bought), abs=1e-12)
    assert rule_now(user)["lots"] == [] and user.get("/api/account").json()["free"]["qty"] == {}
    run(env, 41_000)
    assert user.get("/api/approvals?status=pending").json() == []  # the dip's buying is over
    with env.session() as s:
        r = s.get(Rule, rule["id"])
        assert r is not None and r.state["dips"]["BTC"]["stopped"] is True and r.state["selling"] == {}


def test_a_sell_waiting_from_before_lists_of_lots_still_closes_its_lot(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant")
    bar(env, "ETH", 2_000, timedelta(hours=1))
    rule = make_rule(user, "price_drop", DROP | {"stopLossPct": 10})
    run(env, 1_890, "ETH")
    assert user.patch(f"/api/rules/{rule['id']}", json={"mode": "approve"}).status_code == 200
    run(env, 1_690, "ETH")
    [ask] = user.get("/api/approvals?status=pending").json()
    with env.session() as s:  # as it was stored before 2026-12-25: one lot's id
        r = s.get(Rule, rule["id"])
        assert r is not None
        [lot] = r.state["selling"][ask["id"]]["lots"]
        r.state = r.state | {"selling": {ask["id"]: lot}}
        s.commit()
    assert user.post(f"/api/approvals/{ask['id']}/approve").status_code == 200
    run(env)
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


def test_each_coin_has_its_own_dip_buys_and_cap(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant")
    bar(env, "BTC", 50_000, timedelta(hours=3))
    bar(env, "ETH", 2_000, timedelta(hours=3))
    rule = make_rule(user, "buy_the_dip", DIP | {"coins": ["BTC", "ETH"]})
    detail = user.get("/api/activity").json()[0]["detail"]
    assert detail.startswith("Buys 10% of free cash when BTC or ETH is 5% below its 1-day high, again every "
                             "further 5%, up to 25% for each coin. Sells all of a coin when it's down 30% from the "
                             "average price paid.")
    env.set_price("ETH", 1_896)
    run(env, 47_400)  # both 5.2% down in the same minute: one buy each, BTC first
    f = fills(user)
    assert [(x["coin"], x["usd"]) for x in f] == [("BTC", 1000), ("ETH", 900)]  # ETH: 10% of the cash left
    assert f[1]["why"] == 'Your rule "Buy the BTC and ETH dip": ETH is 5.2% below its 1-day high of $2,000.00.'
    run(env, 44_900)  # BTC's second step; ETH hasn't fallen further
    run(env, 42_400)  # BTC's third, cut to what is left of its own cap (25% of the $10,000 its dip began with)
    assert [(x["coin"], x["usd"]) for x in fills(user)[2:]] == [("BTC", 1000), ("BTC", 500)]
    env.set_price("ETH", 1_796)  # 10.2%: ETH's second step, 10% of the cash its own dip began with
    run(env, 39_000)  # BTC's cap is used up
    assert [(x["coin"], x["usd"]) for x in fills(user)[4:]] == [("ETH", 900)]
    assert [lot["coin"] for lot in rule_now(user)["lots"]] == ["BTC", "ETH", "BTC", "BTC", "ETH"]
    assert rule_now(user)["id"] == rule["id"]


def test_a_waiting_approval_holds_back_only_its_own_coin(env: Env, user: TestClient) -> None:
    bar(env, "BTC", 50_000, timedelta(hours=1))
    bar(env, "ETH", 2_000, timedelta(hours=1))
    make_rule(user, "price_drop", DROP | {"coins": ["BTC", "ETH"]}, mode="approve")
    run(env, 47_000)  # BTC 6% down
    run(env, 46_000)  # no second BTC approval while one waits
    env.set_price("ETH", 1_880)
    run(env)  # ETH 6% down: asks too, though BTC's waits
    assert sorted(a["coin"] for a in user.get("/api/approvals?status=pending").json()) == ["BTC", "ETH"]


def test_price_drop_counts_each_coins_buys(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant")
    bar(env, "BTC", 50_000, timedelta(hours=1))
    bar(env, "ETH", 2_000, timedelta(hours=1))
    make_rule(user, "price_drop", DROP | {"coins": ["BTC", "ETH"], "maxRunsPer30d": 1})
    run(env, 47_000)
    env.set_price("ETH", 1_880)
    run(env)  # ETH's own first buy, though BTC has used its one
    run(env, None, minutes=10)
    bar(env, "BTC", 50_000, timedelta(minutes=5))
    run(env, 47_000)  # BTC again: its 30-day count is used up
    assert [(x["coin"], x["usd"]) for x in fills(user)] == [("BTC", 100), ("ETH", 100)]


def test_a_coin_taken_off_the_rule_keeps_its_stop_loss(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant")
    bar(env, "BTC", 50_000, timedelta(hours=1))
    rule = make_rule(user, "price_drop", DROP | {"coins": ["BTC", "ETH"], "stopLossPct": 10})
    run(env, 47_000)
    assert user.patch(f"/api/rules/{rule['id']}", json={"coins": ["ETH"]}).status_code == 200
    run(env, 41_000)  # 12.8% below the buy
    assert [(x["coin"], x["side"]) for x in fills(user)] == [("BTC", "buy"), ("BTC", "sell")]


def test_a_rule_from_before_coin_lists_carries_on(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant")
    bar(env, "BTC", 50_000, timedelta(hours=3))
    rule = make_rule(user, "buy_the_dip", DIP)
    run(env, 47_400)  # the first step of a dip
    with env.session() as s:  # as it was stored before 2026-12-06: one coin, one dip
        r = s.get(Rule, rule["id"])
        assert r is not None
        r.params = {"coin": "BTC"} | {k: v for k, v in r.params.items() if k != "coins"}
        r.state = {k: v for k, v in r.state.items() if k != "dips"} | {"dip": r.state["dips"]["BTC"]}
        s.commit()
    assert rule_now(user)["coins"] == ["BTC"] and "coin" not in rule_now(user)["params"]
    bar(env, "ETH", 2_000, timedelta(hours=3))
    assert user.patch(f"/api/rules/{rule['id']}", json={"coins": ["BTC", "ETH"]}).status_code == 200
    run(env, 44_900)  # BTC's dip carried on: its second step, not a new dip
    f = fills(user)
    assert [x["usd"] for x in f] == [1000, 1000] and f[1]["why"].endswith("(buy 2 of this dip).")


def test_a_later_coins_failure_keeps_what_an_earlier_coins_trade_wrote(env: Env, user: TestClient,
                                                                       monkeypatch: pytest.MonkeyPatch) -> None:
    user.post("/api/permission/grant")
    bar(env, "BTC", 50_000, timedelta(hours=1))
    make_rule(user, "price_drop", DROP | {"coins": ["BTC", "ETH"], "usd": 1000, "stopLossPct": 10})
    run(env, 47_000)  # a BTC lot
    real = rules._trigger

    def eth_fails(session: Any, rule: Any, acc: Any, now: Any, coin: str) -> Any:
        if coin == "ETH":
            raise RuntimeError("ETH's check failed")
        return real(session, rule, acc, now, coin)

    monkeypatch.setattr(rules, "_trigger", eth_fails)
    run(env, 42_000)  # BTC's stop-loss sells, then ETH's check fails: the lot stays closed, so it is never sold twice
    assert rule_now(user)["lots"] == [] and [x["side"] for x in fills(user)] == ["buy", "sell"]


# --- Buy at a price, Take profit, Trailing stop (2026-12-06) ---

def hand(user: TestClient, side: str, usd: float, coin: str = "BTC", sell_all: bool = False) -> None:
    r = user.post("/api/trades", json={"coin": coin, "side": side, "usd": usd, "all": sell_all})
    assert r.status_code == 200, r.text


def free_btc(user: TestClient) -> float:
    out: float = user.get("/api/account").json()["free"]["qty"].get("BTC", 0)
    return out


def test_buy_at_price_buys_once_and_a_new_price_arms_it_again(env: Env, user: TestClient) -> None:
    assert rules.price_text(60_000) == "$60,000" and rules.price_text(60_000.5) == "$60,000.5"
    assert rules.price_text(0.12345) == "$0.12345" and rules.price_text(0.00001) == "$0.00001"
    user.post("/api/permission/grant")
    at = {"usd": 100, "price": 45_000, "stopLossPct": 10}
    r = user.post("/api/rules", json=body("buy_at_price", at | {"coins": ["BTC", "ETH"]}))
    assert r.json()["error"]["message"] == "Pick one coin: this rule buys that coin at the price you pick."
    r = user.post("/api/rules", json=body("buy_at_price", {"coin": "BTC", "usd": 100, "stopLossPct": 10}))
    assert r.json()["error"]["message"] == "Please pick the price to buy at."
    rule = make_rule(user, "buy_at_price", at | {"coin": "BTC"})
    assert rule["name"] == "Buy BTC at $45,000"
    run(env, 46_000)
    run(env, 45_000)  # at the price: buys
    run(env, 44_000)  # once
    assert [(f["side"], f["usd"]) for f in fills(user)] == [("buy", 100)] and len(rule_now(user)["lots"]) == 1
    assert fills(user)[0]["why"] == ('Your rule "Buy BTC at $45,000": BTC is at $45,000.00, at or below the $45,000 '
                                     "you picked.")
    user.patch(f"/api/rules/{rule['id']}", json={"params": {"stopLossPct": 12}})  # not a new price: still done
    run(env, 43_000)
    assert len(fills(user)) == 1
    patched = user.patch(f"/api/rules/{rule['id']}", json={"params": {"price": 42_500.5}}).json()
    assert patched["name"] == "Buy BTC at $42,500.5"  # our name follows the price
    run(env, 42_000)  # a new price arms it again
    assert [f["side"] for f in fills(user)] == ["buy", "buy"] and len(rule_now(user)["lots"]) == 2


def test_take_profit_sells_part_when_up_from_what_you_paid_and_again_each_rise(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant")
    env.set_price("BTC", 50_000)
    hand(user, "buy", 1000)  # 0.01994 BTC: about $50,150 a coin with the fee
    rule = make_rule(user, "take_profit", {"coin": "BTC", "risePct": 20, "sellPct": 25})
    assert rule["name"] == "Take profit on BTC at +20%" and "stopLossPct" not in rule["params"]
    run(env, 60_100)  # 19.8% above what was paid: not yet
    assert len(fills(user)) == 1
    run(env, 60_200)
    sold = fills(user)[-1]
    assert sold["side"] == "sell" and 300 <= sold["usd"] <= 301  # a quarter of 0.01994 BTC
    assert sold["why"] == ('Your rule "Take profit on BTC at +20%": take profit. BTC is 20.0% above the $50,150.45 '
                           "you paid.")
    run(env, 70_000)  # the next sale is 20% above the last one ($72,240)
    assert len(fills(user)) == 2
    run(env, 72_300)
    assert fills(user)[-1]["why"].endswith("and above the $60,200.00 it last sold at.") and len(fills(user)) == 3
    hand(user, "sell", 1, sell_all=True)  # holds none: it starts over
    run(env, 72_300)
    hand(user, "buy", 1000)  # paid $72,517 a coin this time
    run(env, 80_000)
    assert len(fills(user)) == 5  # nothing: 10.3% above what was paid
    run(env, 87_100)  # 20.1% above: the old sale at $72,300 no longer counts
    assert fills(user)[-1]["side"] == "sell" and len(fills(user)) == 6


def test_trailing_stop_sells_all_after_a_fall_from_its_high(env: Env, user: TestClient) -> None:
    env.set_price("BTC", 50_000)
    hand(user, "buy", 1000)
    rule = make_rule(user, "trailing_stop", {"coins": ["BTC", "ETH"], "trailPct": 10}, mode="approve")
    assert rule["name"] == "Trailing stop on BTC and ETH at 10%"
    run(env, 50_000)
    run(env, 60_000)
    bar(env, "BTC", 62_000, timedelta(minutes=1))  # a high between two checks counts too
    run(env, 56_000)  # 9.7% below $62,000
    assert user.get("/api/approvals?status=pending").json() == []
    run(env, 55_700)  # 10.2% below: asks, and sells everything once approved
    pending = user.get("/api/approvals?status=pending").json()
    assert len(pending) == 1 and pending[0]["side"] == "sell" and pending[0]["coin"] == "BTC"
    run(env, 55_000)  # waits for the answer: no second ask
    assert len(user.get("/api/approvals?status=pending").json()) == 1
    r = user.post(f"/api/approvals/{pending[0]['id']}/approve")
    assert r.status_code == 200, r.text
    assert free_btc(user) == 0 and fills(user)[-1]["why"] == (  # the price fell again before the OK
        'Your rule "Trailing stop on BTC and ETH at 10%": trailing stop. BTC is 10.2% below $62,000.00, its highest '
        "since you bought it. Re-sized from $1,110.65 to $1,096.70: what it sells is worth at today's price.")
    run(env, 40_000)  # holds none: nothing, and its high is forgotten
    with env.session() as s:
        row = s.get(Rule, rule["id"])
        assert row is not None and row.state["trails"] == {}


def test_sell_rules_need_no_coin_in_the_permission(env: Env, user: TestClient) -> None:
    env.set_price("SOL", 100)
    hand(user, "buy", 500, coin="SOL")
    make_rule(user, "trailing_stop", {"coin": "SOL", "trailPct": 5})
    run(env, 100, coin="SOL")
    run(env, 90, coin="SOL")  # Auto-trade, no permission yet: blocked
    assert [f["side"] for f in fills(user)] == ["buy"]
    user.post("/api/permission/grant")
    with env.session() as s:  # a permission that covers only BTC: a sell back to cash still goes through
        p = s.scalars(select(Permission)).one()
        p.allowed_coins = ["BTC"]
        s.commit()
    run(env, 90, coin="SOL", minutes=60 * 24)  # the next day: tried again
    assert [f["side"] for f in fills(user)] == ["buy", "sell"]


def test_trailing_stop_starts_over_with_a_new_holding_after_a_pause_or_a_coin_change(env: Env,
                                                                                     user: TestClient) -> None:
    user.post("/api/permission/grant")
    env.set_price("BTC", 50_000)
    hand(user, "buy", 1000)
    rule = make_rule(user, "trailing_stop", {"coins": ["BTC", "ETH"], "trailPct": 10})
    run(env, 60_000)  # its high: $60,000
    user.patch(f"/api/rules/{rule['id']}", json={"status": "paused"})
    hand(user, "sell", 1, sell_all=True)  # sold by hand, then bought again lower, while it was paused
    run(env, 40_000)
    hand(user, "buy", 1000)
    user.patch(f"/api/rules/{rule['id']}", json={"status": "active"})
    run(env, 40_000)  # a new holding: its high starts at $40,000, not the old $60,000
    assert fills(user)[-1]["side"] == "buy"
    user.patch(f"/api/rules/{rule['id']}", json={"coins": ["ETH"]})  # the same with BTC taken off and put back
    hand(user, "sell", 1, sell_all=True)
    run(env, 30_000)
    hand(user, "buy", 1000)
    user.patch(f"/api/rules/{rule['id']}", json={"coins": ["BTC", "ETH"]})
    run(env, 30_000)
    assert fills(user)[-1]["side"] == "buy"
    run(env, 26_900)  # 10.3% below the new high: sells
    assert fills(user)[-1]["side"] == "sell" and free_btc(user) == 0


def test_take_profit_counts_what_the_free_pool_paid_and_a_stopped_strategys_coins(env: Env,
                                                                                    user: TestClient) -> None:
    user.post("/api/permission/grant")
    env.set_price("BTC", 30_000)
    r = user.post("/api/subscriptions", json={"strategy": "steady-mix", "allocationUsd": 1000, "mode": "approve"})
    assert r.status_code == 200, r.text
    sub = r.json()["id"]
    with env.session() as s:  # the strategy buys BTC cheaper than the free pool will
        acc = s.scalars(select(Account)).one()
        res = submit(s, TradeIntent(account_id=acc.id, pool=sub, coin="BTC", side="buy", usd_cents=90_000,
                                    source="manual", why="test"), env.clock.now())
        assert res.status == "filled", res
    env.set_price("BTC", 50_000)
    hand(user, "buy", 1000)  # the free pool's BTC: about $50,150 a coin
    make_rule(user, "take_profit", {"coin": "BTC", "risePct": 20, "sellPct": 25})
    run(env, 49_000)  # below what the free pool paid: nothing (the strategy's cheaper coins don't count)
    assert len(fills(user)) == 2
    assert user.delete(f"/api/subscriptions/{sub}").status_code == 200  # its coins move to the free pool
    run(env, 49_000)  # now they count, at what the strategy paid (its buy was capped at $600.72): $1,600.72 in all
    assert fills(user)[-1]["side"] == "sell"
    assert "22.2% above the $40,114.27 you paid." in fills(user)[-1]["why"]


def test_take_profit_asks_once_a_day_even_when_what_was_paid_moves(env: Env, user: TestClient) -> None:
    env.set_price("BTC", 50_000)
    hand(user, "buy", 1000)
    make_rule(user, "take_profit", {"coin": "BTC", "risePct": 20, "sellPct": 25}, mode="approve")
    run(env, 80_000)
    pending = user.get("/api/approvals?status=pending").json()
    assert len(pending) == 1
    user.post(f"/api/approvals/{pending[0]['id']}/skip")
    hand(user, "buy", 1000)  # what was paid moves: still not asked again today
    run(env, 80_000)
    assert user.get("/api/approvals?status=pending").json() == []
    run(env, 80_000, minutes=60 * 24)  # the next day: asked again
    assert len(user.get("/api/approvals?status=pending").json()) == 1


def test_buy_at_price_a_new_price_cancels_the_ask_at_the_old_one(env: Env, user: TestClient) -> None:
    rule = make_rule(user, "buy_at_price", {"coin": "BTC", "usd": 100, "price": 45_000, "stopLossPct": 10},
                     mode="approve")
    run(env, 44_000)
    assert len(user.get("/api/approvals?status=pending").json()) == 1
    user.patch(f"/api/rules/{rule['id']}", json={"params": {"price": 40_000}})
    assert user.get("/api/approvals?status=pending").json() == []
    with env.session() as s:
        a = s.scalars(select(Approval)).one()
        assert (a.status, a.status_reason) == ("skipped", "Cancelled when you changed this rule's coin or price.")
    run(env, 41_000)
    assert user.get("/api/approvals?status=pending").json() == []
    run(env, 40_000)  # at the new price: asks
    assert len(user.get("/api/approvals?status=pending").json()) == 1
