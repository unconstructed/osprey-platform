"""Fee guards (owner, 2026-12-06). Step A: every exit at least 2% from the buy price, Momentum switching at most every
6 hours, older settings below the new lowest raised at startup (Activity and the inbox say so), and each strategy's
fees in the last 30 days. Step B: the fee budget slows a strategy, never stops it: once used up, at most one buy a
week (an ask waiting for an OK counts), sells always, and the buy it waited for made in one trade (with the
strategy's next buy if that comes first, at once if the customer raises the budget); it is checked last, so a pause
or the permission says what really holds a buy back."""

from datetime import timedelta
from typing import Any

from conftest import T0, Env
from fastapi.testclient import TestClient
from sqlalchemy import select
from test_freepool_rules import DROP, body
from test_trading_risk import post_signals, signal
from test_trading_subscriptions import model_account, subscribe

from osprey_api import scheduler
from osprey_api.freepool import rules
from osprey_api.models import CatchUp, Rule, Subscription, iso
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


# --- step B: the fee budget ---

SLOWED = ("BTC dip buyer has used up its fee budget: $1.50 in fees in the last 30 days, and its budget is $0.99 "
          "(0.1% of its money). Until its fees are back under budget it buys at most once a week, so this buy waits "
          "until 7 Dec, 12:00 UTC. It catches up then, or sooner if you raise the budget, in one trade at that day's "
          "price.")


def owed(env: Env) -> dict[str, str]:
    with env.session() as s:
        return {r.coin: r.cause for r in s.scalars(select(CatchUp))}


def the_sub(user: TestClient) -> dict[str, Any]:
    out: dict[str, Any] = user.get("/api/subscriptions").json()[0]
    return out


def used_up(env: Env, user: TestClient, **body: object) -> dict[str, Any]:
    """BTC dip buyer, 1,000 USD, a 0.1% budget, used up by its first buy (500 USD, a 1.50 fee) at T0."""
    user.post("/api/permission/grant")
    sub = subscribe(user, strategy="dip-buy-btc", feeBudgetPct=0.1, **body)
    assert (sub["feeBudgetPct"], sub["feeBudgetUsd"], sub["nextBuyAt"]) == (0.1, 1, None)
    post_signals(env, signal(env, "sig-1", 0.5))
    sub = the_sub(user)
    assert (sub["fees30dUsd"], sub["feeBudgetUsd"], sub["nextBuyAt"]) == (1.5, 0.99, iso(T0 + timedelta(days=7)))
    return sub


def test_a_used_up_budget_slows_buys_to_one_a_week_and_sells_always_pass(env: Env, user: TestClient) -> None:
    used_up(env, user)
    env.advance(days=1)
    post_signals(env, signal(env, "sig-2", 0.8))
    blocked = user.get("/api/activity").json()[0]
    assert (blocked["kind"], blocked["detail"]) == ("blocked", SLOWED) and owed(env) == {"BTC": "fee_budget"}
    env.advance(hours=6)
    post_signals(env, signal(env, "sig-3", 0.9))  # the next decision: Activity says so again, the inbox once a week
    assert [a["kind"] for a in user.get("/api/activity").json()][:2] == ["blocked", "blocked"]
    assert len([m for m in user.get("/api/inbox").json() if m["kind"] == "blocked"]) == 1

    env.advance(hours=6)
    post_signals(env, signal(env, "sig-4", 0.2))  # a sell goes through and replaces what was owed
    sold = user.get("/api/activity").json()[0]
    assert (sold["kind"], sold["fill"]["side"]) == ("trade", "sell") and owed(env) == {}
    post_signals(env, signal(env, "sig-5", 0.6))
    assert owed(env) == {"BTC": "fee_budget"}
    n = len(user.get("/api/activity").json())
    scheduler.run_job("catch_up_retries", env.advance(minutes=5))  # still inside the week: no retry, nothing written
    assert len(user.get("/api/activity").json()) == n and owed(env) == {"BTC": "fee_budget"}

    env.advance(days=6)  # a week after its last buy
    scheduler.run_job("catch_up_retries", env.clock.now())
    made = user.get("/api/activity").json()[0]
    assert made["kind"] == "trade" and made["why"].startswith("Made after waiting for the fee budget. BTC fell 3.1%")
    sub = the_sub(user)
    assert owed(env) == {} and 0.59 < sub["sleeve"]["qty"]["BTC"] * 50_000 / sub["sleeve"]["valueUsd"] < 0.61
    assert sub["nextBuyAt"] == iso(env.clock.now() + timedelta(days=7))  # still used up: the next week starts


def test_raising_the_budget_makes_the_waiting_buy_at_once(env: Env, user: TestClient) -> None:
    sub = used_up(env, user, mode="auto")
    env.advance(days=1)
    post_signals(env, signal(env, "sig-2", 0.8))
    assert owed(env) == {"BTC": "fee_budget"}
    for bad in (0.05, 10.5):
        r = user.patch(f"/api/subscriptions/{sub['id']}", json={"feeBudgetPct": bad})
        assert message(r) == "The fee budget must be from 0.1 to 10 percent."
    r = user.patch(f"/api/subscriptions/{sub['id']}", json={"feeBudgetPct": 5})
    assert r.status_code == 200 and (r.json()["feeBudgetPct"], r.json()["nextBuyAt"]) == (5, None)
    made, changed = user.get("/api/activity").json()[:2]
    assert made["kind"] == "trade" and made["why"].startswith("Made after you raised the fee budget. BTC fell 3.1%")
    assert (changed["kind"], changed["detail"]) == ("subscription_changed", "Fee budget 5%.") and owed(env) == {}
    assert subscribe(user, strategy="steady-mix", allocationUsd=10)["feeBudgetPct"] == 1  # the default
    r = user.post("/api/subscriptions", json={"strategy": "steady-mix", "allocationUsd": 10, "mode": "approve",
                                               "feeBudgetPct": 20})
    assert message(r) == "The fee budget must be from 0.1 to 10 percent."


def test_in_approve_mode_the_budget_decides_whether_to_ask(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant")
    sub = subscribe(user, strategy="dip-buy-btc", mode="approve", feeBudgetPct=0.1)
    post_signals(env, signal(env, "sig-1", 0.5))
    asked = user.get("/api/approvals?status=pending").json()
    assert user.post(f"/api/approvals/{asked[0]['id']}/approve").status_code == 200
    assert the_sub(user)["nextBuyAt"] == iso(T0 + timedelta(days=7))
    env.advance(days=1)
    post_signals(env, signal(env, "sig-2", 0.8))
    assert user.get("/api/approvals?status=pending").json() == [] and owed(env) == {"BTC": "fee_budget"}
    env.advance(days=6)
    scheduler.run_job("catch_up_retries", env.clock.now())
    asked = user.get("/api/approvals?status=pending").json()
    assert len(asked) == 1 and asked[0]["why"].startswith("Made after waiting for the fee budget.")
    assert sub["id"] == asked[0]["subscriptionId"]


def momentum(env: Env, user: TestClient, mode: str) -> dict[str, Any]:
    """Bold momentum on its defaults (it follows signals, one coin each), a 0.1% budget used up by a BTC buy at T0."""
    user.post("/api/permission/grant")
    sub = subscribe(user, strategy="momentum-bold", mode=mode, feeBudgetPct=0.1)
    post_signals(env, signal(env, "btc-1", 0.5, strategy="momentum-bold"))
    if mode == "approve":
        asked = user.get("/api/approvals?status=pending").json()
        assert user.post(f"/api/approvals/{asked[0]['id']}/approve").status_code == 200
    assert the_sub(user)["nextBuyAt"] == iso(T0 + timedelta(days=7))
    return sub


def test_a_held_back_buy_goes_with_the_strategys_next_buy_after_the_week(env: Env, user: TestClient) -> None:
    momentum(env, user, "auto")
    env.advance(days=1)
    post_signals(env, signal(env, "eth-1", 0.2, strategy="momentum-bold", coin="ETH", price=2000))
    assert owed(env) == {"ETH": "fee_budget"}
    env.advance(days=6, minutes=1)  # the week is over; a new decision comes before the retry job's next run
    post_signals(env, signal(env, "sol-1", 0.1, strategy="momentum-bold", coin="SOL", price=70))
    trades = [a for a in user.get("/api/activity").json() if a["kind"] == "trade"][:2]
    assert sorted(t["fill"]["coin"] for t in trades) == ["ETH", "SOL"] and owed(env) == {}
    assert {t["at"] for t in trades} == {iso(env.clock.now())}  # the same moment: one buy for the week
    eth = next(t for t in trades if t["fill"]["coin"] == "ETH")
    assert eth["why"].startswith("Made after waiting for the fee budget.")


def test_in_approve_mode_an_ask_waiting_for_an_ok_is_the_weeks_buy(env: Env, user: TestClient) -> None:
    momentum(env, user, "approve")
    env.advance(days=8)
    post_signals(env, signal(env, "btc-2", 0.6, strategy="momentum-bold"))
    assert len(user.get("/api/approvals?status=pending").json()) == 1
    env.advance(minutes=2)  # another decision while the first ask still waits: not asked this week
    post_signals(env, signal(env, "eth-1", 0.2, strategy="momentum-bold", coin="ETH", price=2000))
    assert len(user.get("/api/approvals?status=pending").json()) == 1 and owed(env) == {"ETH": "fee_budget"}


def test_a_pause_not_the_budget_is_what_holds_a_buy_back(env: Env, user: TestClient) -> None:
    used_up(env, user)
    env.advance(days=1)
    user.post("/api/me/pause")
    post_signals(env, signal(env, "sig-2", 0.8))
    blocked = user.get("/api/activity").json()[0]
    assert blocked["detail"].endswith("The strategy catches up when you resume.") and owed(env) == {"BTC": "paused"}
