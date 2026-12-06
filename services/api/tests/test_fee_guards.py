"""Fee guards, step A (owner, 2026-12-06): every exit at least 2% from the buy price, Momentum switching at most every
6 hours, older settings below the new lowest raised at startup (Activity and the inbox say so), and each strategy's
fees in the last 30 days."""

from typing import Any

from conftest import Env
from fastapi.testclient import TestClient
from test_freepool_rules import DROP, body
from test_trading_subscriptions import model_account, subscribe

from osprey_api.freepool import rules
from osprey_api.models import Rule, Subscription
from osprey_api.trading import subscriptions


def message(r: Any) -> str:
    assert r.status_code == 400, r.text
    out: str = r.json()["error"]["message"]
    return out


def test_exits_under_2_percent_and_switching_under_6_hours_are_refused(user: TestClient) -> None:
    sub = {"allocationUsd": 1000, "mode": "approve"}
    r = user.post("/api/subscriptions", json=sub | {"strategy": "dip-buy-btc", "settings": {"takeProfitPct": 1}})
    assert message(r) == "Take profit at must be a whole number from 2% to 100%."
    r = user.post("/api/subscriptions", json=sub | {"strategy": "dip-buy-btc", "settings": {"stopLossPct": 1}})
    assert message(r) == "Stop-loss at must be a whole number from 2% to 50%, or 0 for off."
    r = user.post("/api/subscriptions", json=sub | {"strategy": "momentum-bold", "settings": {"rotateHours": 5}})
    assert message(r) == "Switch every must be a whole number from 6 hours to 720 hours."
    assert message(user.post("/api/rules", json=body("price_drop", DROP | {"stopLossPct": 1.5}))) == (
        "Pick a stop-loss (how far below the buy price to sell) from 2% to 50%.")
    assert message(user.post("/api/rules", json=body("price_drop", DROP | {"takeProfitPct": 1}))) == (
        "Pick a take-profit (how far above the buy price to sell) from 2% to 100%.")
    stop = next(s for s in user.get("/api/strategies/dip-buy-btc").json()["settings"] if s["key"] == "stopLossPct")
    assert (stop["min"], stop["off"], stop["default"]) == (2, True, 0)  # 0 still turns it off


def test_older_settings_under_the_new_lowest_are_raised_at_startup(env: Env, user: TestClient) -> None:
    dip = subscribe(user, strategy="dip-buy-btc", mode="approve", settings={"takeProfitPct": 2, "stopLossPct": 0})
    mom = subscribe(user, strategy="momentum-bold", mode="approve", settings={"rotateHours": 6})
    rule = user.post("/api/rules", json=body("price_drop", DROP | {"takeProfitPct": 2}, mode="approve")).json()
    with env.session() as s:  # as an older version stored them
        s.get(Subscription, dip["id"]).settings = {**dip["settings"], "takeProfitPct": 1}  # type: ignore[union-attr]
        s.get(Subscription, mom["id"]).settings = {**mom["settings"], "rotateHours": 1}  # type: ignore[union-attr]
        old = s.get(Rule, rule["id"])
        assert old is not None
        old.params = {**old.params, "stopLossPct": 1, "takeProfitPct": 1.5}
        s.commit()
        for _ in range(2):  # a second start changes nothing more
            subscriptions.raise_to_minimums(s, env.clock.now())
            rules.raise_to_minimums(s, env.clock.now())

    subs = {x["id"]: x for x in user.get("/api/subscriptions").json()}
    assert subs[dip["id"]]["settings"] | {} == dip["settings"]  # take-profit back to 2, the stop-loss still off
    assert subs[mom["id"]]["settings"]["rotateHours"] == 6 and subs[mom["id"]]["customSettings"] is True
    params = next(r for r in user.get("/api/rules").json() if r["id"] == rule["id"])["params"]
    assert (params["stopLossPct"], params["takeProfitPct"]) == (2, 2)

    inbox = {m["title"]: m["body"] for m in user.get("/api/inbox").json() if m["kind"] == "settings_raised"}
    assert inbox == {
        "We raised a setting of BTC dip buyer": "Take profit at 2% (was 1%). That's the new lowest: below it, fees "
                                                "can take most of the gains. You can change it in the strategy's "
                                                "settings.",
        "We raised a setting of Bold momentum": "Switch every 6 hours (was 1 hour). That's the new lowest: below it, "
                                                "fees can take most of the gains. You can change it in the "
                                                "strategy's settings.",
        f"We raised a setting of your rule {rule['name']}": "Stop-loss 2% (was 1%); Take-profit 2% (was 1.5%). "
                                                            "That's the new lowest: below it, the fees on the buy "
                                                            "and the sell take most of the move. You can change it "
                                                            "in the rule's settings.",
    }
    changed = [a["detail"] for a in user.get("/api/activity").json() if a["kind"] == "subscription_changed"]
    assert sorted(changed) == [
        "Switch every 6 hours (was 1 hour): the new lowest, so fees don't take most of the gains.",
        "Take profit at 2% (was 1%): the new lowest, so fees don't take most of the gains.",
    ]


def test_each_strategy_shows_its_fees_in_the_last_30_days(env: Env, user: TestClient) -> None:
    model_account(env, "steady-mix", {"BTC": 0.24, "ETH": 0.16})
    user.post("/api/permission/grant")
    sub = subscribe(user)  # the starting position buys about 240 USD of BTC and 160 of ETH, 0.3% fee each
    assert sub["fees30dUsd"] == 1.2
    env.advance(days=31)
    assert user.get("/api/subscriptions").json()[0]["fees30dUsd"] == 0
