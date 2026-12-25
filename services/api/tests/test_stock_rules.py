"""Stock rules (osprey_api/stockrules.py): making, pausing and deleting rules, the money a rule that buys keeps, its
book and open buys, and the shares that are yours for Take profit and Trailing stop, on Alpaca paper (FakeAlpaca,
whose market keeps New York hours by the test clock). Rules are decided by the real osprey_strategies.stock_rules.decide
through the engine's endpoints (conftest.rule_round, on the closes each test gives); conftest.run_fill records a
trade by hand.

The test clock starts on Monday 2026-11-30 at 07:00 New York (12:00 UTC); the market opens at 9:30.
"""

from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

import httpx
import pytest
from conftest import (
    ADMIN_TOKEN,
    ENGINE_TOKEN,
    QUIZ_EXPERIENCED,
    Env,
    add_rule_test,
    rule_round,
    run_fill,
    save_fixture,
    sign_in,
    take_quiz,
)
from fakes import NEW_YORK
from fastapi.testclient import TestClient

from osprey_api import scheduler, stockmix, stockrules, stocks
from osprey_api.models import StockRebalance, StockSubscription

ENGINE = {"Authorization": f"Bearer {ENGINE_TOKEN}"}
ADMIN = {"Authorization": f"Bearer {ADMIN_TOKEN}"}
DIP: dict[str, Any] = {"template": "buy_the_dip", "symbols": ["SPY"], "params": {"stopLossPct": 10},
                       "allocationUsd": 1000}
TAKE: dict[str, Any] = {"template": "take_profit", "symbols": ["SPY"], "params": {}, "allocationUsd": 0}
TEST_NEEDED = ("test_needed", "Test it first: run the test for these exact settings before you start.")


@pytest.fixture(autouse=True)
def _market(env: Env) -> None:
    env.alpaca.now = env.clock.now  # the market's hours follow the test clock


def at(env: Env, day: int, hour: int, minute: int = 0, month: int = 12) -> datetime:
    """Moves the test clock to a New York time (2026)."""
    t = datetime(2026, month, day, hour, minute, tzinfo=NEW_YORK).astimezone(UTC)
    env.clock.set(t)
    env.prices.refresh_quotes(t)
    return t


def key_of(user: TestClient) -> str:
    return f"device:{user.headers['X-Device-Id']}"


def start(user: TestClient, env: Env, rule: dict[str, Any], test: bool = True, **kw: Any) -> httpx.Response:
    """POST /stocks/rules; with `test`, a finished Test it first of these settings comes with it."""
    body = {**rule, **kw}
    if test and "testId" not in kw:
        body["testId"] = add_rule_test(env, key_of(user), rule)
    return user.post("/api/stocks/rules", json=body)


def started(user: TestClient, env: Env, rule: dict[str, Any], **kw: Any) -> dict[str, Any]:
    r = start(user, env, rule, **kw)
    assert r.status_code == 200, r.text
    out: dict[str, Any] = r.json()
    return out


def error(r: httpx.Response) -> tuple[str, str]:
    e = r.json()["error"]
    return e["code"], e["message"]


def activity(user: TestClient) -> list[dict[str, Any]]:
    return user.get("/api/activity").json()  # type: ignore[no-any-return]


def rules(user: TestClient) -> list[dict[str, Any]]:
    r = user.get("/api/stocks/rules")
    assert r.status_code == 200, r.text
    return r.json()["rules"]  # type: ignore[no-any-return]


def rule_of(user: TestClient, rule_id: str) -> dict[str, Any]:
    return next(r for r in rules(user) if r["id"] == rule_id)


def facts(env: Env, rule_id: str) -> dict[str, Any]:
    """What engine-stocks will be given for the rule (stockrules.facts), with the paper account read now."""
    with env.session() as s:
        run = s.get(StockSubscription, rule_id)
        assert run is not None
        key = stockmix.account_of(run)
        h = stocks.get_stocks().holdings(key, stocks.broker_at(s, run.owner, run.user_key), env.clock.now(),
                                         fresh=True)
        return stockrules.facts(s, run, h)


def order(user: TestClient, symbol: str, side: str, usd: float) -> dict[str, Any]:
    r = user.post("/api/stocks/orders", json={"symbol": symbol, "side": side, "usd": usd})
    assert r.status_code == 200, r.text
    out: dict[str, Any] = r.json()
    return out


# --- templates and starting ---

def test_the_five_templates(env: Env, user: TestClient) -> None:
    got = user.get("/api/stocks/rules/templates").json()
    assert [t["template"] for t in got] == ["buy_the_dip", "price_drop", "buy_at_price", "take_profit",
                                            "trailing_stop"]
    assert [t["buys"] for t in got] == [True, True, True, False, False]
    assert [t["oneCoin"] for t in got] == [False, False, True, False, False]
    assert all(t["placeholder"] is True for t in got)
    stop = next(p for p in got[0]["params"] if p["key"] == "stopLossPct")
    assert (stop["min"], stop["max"], stop["default"], stop["optional"]) == (2, 50, 10, False)
    save_fixture("stock-rule-templates", got)


def test_a_rule_that_buys_checks_everything_and_keeps_its_money(env: Env, user: TestClient) -> None:
    def bad(**kw: Any) -> tuple[str, str]:
        return error(start(user, env, {**DIP, **kw}, test=False))

    assert bad(params={}) == ("bad_settings", "Every rule needs a stop-loss: pick how far below the buy price to sell "
                                              "(2% to 50%).")
    assert bad(symbols=["NOPE"]) == ("bad_settings", "NOPE can't be traded here.")
    assert bad(allocationUsd=99) == ("bad_settings", "Money for this rule starts at $100.")
    assert bad(name="x") == TEST_NEEDED  # good settings, but no test
    r = start(user, env, {**DIP, "symbols": ["AAPL"]})
    assert error(r)[0] == "locked" and "Training wheels allows only the funds" in error(r)[1]  # step 3's text
    assert error(start(user, env, DIP, mode="auto")) == (  # Training wheels may Auto-trade, with the permission
        "permission_needed", "Auto-trade needs the auto-trading permission. Turn it on in Account, or start with "
                             "Approve each trade.")
    assert error(start(user, env, DIP, testId=add_rule_test(env, "device:someone-else", DIP))) == TEST_NEEDED
    other_money = add_rule_test(env, key_of(user), {**DIP, "allocationUsd": 2000})
    assert error(start(user, env, DIP, testId=other_money)) == TEST_NEEDED
    running = add_rule_test(env, key_of(user), DIP, status="running")
    assert error(start(user, env, DIP, testId=running)) == TEST_NEEDED
    env.alpaca.cash = Decimal("2500")
    assert error(start(user, env, {**DIP, "allocationUsd": 3000})) == (
        "not_enough_cash", "You have $2,500.00 of stock cash free, so this rule wasn't started.")
    assert env.client.post("/api/admin/strategies/rule:buy_the_dip/halt", headers=ADMIN,
                           json={"halted": True}).status_code == 200
    assert error(start(user, env, DIP)) == ("strategy_halted", stockrules.HALTED)
    env.client.post("/api/admin/strategies/rule:buy_the_dip/halt", headers=ADMIN, json={"halted": False})

    failed = add_rule_test(env, key_of(user), DIP, status="failed")  # not enough history: still unlocks
    rule = started(user, env, DIP, testId=failed)
    assert rule["name"] == "Buy the SPY dip" and rule["template"] == "buy_the_dip" and rule["symbols"] == ["SPY"]
    assert rule["params"] == {"dropPct": 5, "lookbackDays": 20, "buyPctOfCash": 25, "furtherDropPct": 5,
                              "maxPctOfCash": 100, "stopLossPct": 10}
    assert rule["mode"] == "approve" and rule["status"] == "active" and rule["pausedReason"] is None
    assert rule["owner"] == "osprey" and rule["ownerName"] == "Osprey's Demo account"
    assert rule["allocationUsd"] == 1000 and rule["valueUsd"] == 1000 and rule["cashUsd"] == 1000
    assert rule["holdings"] == [{"symbol": "SPY", "qty": 0.0, "valueUsd": 0.0}]
    assert rule["lots"] == [] and rule["yourShares"] == [] and rule["waitingRebalanceId"] is None
    assert rule["nextCheckAt"] == "2026-11-30T15:00:00Z" and rule["lastTradeAt"] is None  # 10:00 New York today
    e = activity(user)[0]
    assert e["kind"] == "subscription_started" and e["title"] == "Started rule Buy the SPY dip"
    assert e["detail"] == "$1,000.00 kept for it from your stock cash. Approve each trade, in Osprey's Demo account."
    with env.session() as s:
        row = s.get(StockSubscription, rule["id"])
        assert row is not None and row.mix == "rule:buy_the_dip" and row.allocation_cents == 100_000
        assert row.settings == {"template": "buy_the_dip", "symbols": ["SPY"], "params": rule["params"],
                                "name": "Buy the SPY dip", "since": "2026-11-30"}

    # The money is kept: hand buys and new mixes see less.
    assert user.get("/api/stocks/account").json()["freeCash"] == 1500
    assert error(user.post("/api/stocks/orders", json={"symbol": "SPY", "side": "buy", "usd": 1600})) == (
        "not_enough_cash", "You have $1,500.00 of stock cash free, so this buy wasn't sent. ($1,000.00 is kept for "
                           "stock mixes and rules.)")
    assert error(user.post("/api/stocks/subscriptions", json={"mix": "stocks-steady", "allocationUsd": 1600})) == (
        "not_enough_cash", "You have $1,500.00 of stock cash free, so this mix wasn't started.")
    assert error(start(user, env, {**DIP, "allocationUsd": 1600})) == (
        "not_enough_cash", "You have $1,500.00 of stock cash free, so this rule wasn't started.")
    named = started(user, env, {**DIP, "allocationUsd": 200}, name="  My   first\ndip ")
    assert named["name"] == "My first dip"
    assert user.get("/api/stocks/account").json()["freeCash"] == 1300


def test_take_profit_needs_no_money_and_may_watch_any_symbol(env: Env, user: TestClient) -> None:
    assert error(start(user, env, {**TAKE, "allocationUsd": 500}, test=False)) == (
        "bad_settings", "This rule sells only your own shares, so it needs no money.")
    rule = started(user, env, {**TAKE, "symbols": ["AAPL"]})  # Training wheels: sells are never locked
    assert rule["name"] == "Take profit on AAPL at +20%" and rule["params"] == {"risePct": 20, "sellPct": 25}
    assert rule["allocationUsd"] == 0 and rule["valueUsd"] is None and rule["cashUsd"] == 0
    assert rule["holdings"] == [] and rule["lots"] == [] and rule["yourShares"] == [{"symbol": "AAPL", "qty": 0.0}]
    assert user.get("/api/stocks/account").json()["freeCash"] == 100000
    e = activity(user)[0]
    assert e["title"] == "Started rule Take profit on AAPL at +20%"
    assert e["detail"] == "It sells only your own shares. Approve each trade, in Osprey's Demo account."
    trail = started(user, env, {"template": "trailing_stop", "symbols": ["SPY", "aapl"]})  # no money sent at all
    assert trail["name"] == "Trailing stop on SPY and AAPL at 10%" and trail["symbols"] == ["SPY", "AAPL"]


def test_at_most_20_live_rules(env: Env, user: TestClient) -> None:
    tid = add_rule_test(env, key_of(user), TAKE)
    made = [started(user, env, TAKE, testId=tid) for _ in range(20)]
    too_many = ("too_many_rules", "You can have up to 20 stock rules. Delete one to make another.")
    assert error(start(user, env, TAKE, testId=tid)) == too_many
    user.patch(f"/api/stocks/rules/{made[0]['id']}", json={"paused": True})
    assert error(start(user, env, TAKE, testId=tid)) == too_many  # a paused rule still counts
    assert user.delete(f"/api/stocks/rules/{made[0]['id']}").status_code == 200
    started(user, env, TAKE, testId=tid)


# --- listing, pausing, deleting ---

def test_list_pause_and_delete(env: Env, user: TestClient) -> None:
    dip = started(user, env, DIP)
    env.advance(seconds=1)
    take = started(user, env, TAKE)
    assert [r["id"] for r in rules(user)] == [take["id"], dip["id"]]  # newest first
    assert user.get("/api/stocks/subscriptions").json()["subscriptions"] == []  # never among the stock mixes

    out = user.patch(f"/api/stocks/rules/{dip['id']}", json={"paused": True}).json()
    assert out["status"] == "paused" and out["pausedReason"] == "user" and out["nextCheckAt"] is None
    e = activity(user)[0]
    assert e["title"] == "Changed Buy the SPY dip" and e["detail"] == "Paused."
    assert error(user.patch(f"/api/stocks/rules/{dip['id']}", json={"mode": "auto"}))[0] == "permission_needed"
    assert user.patch(f"/api/stocks/rules/{dip['id']}", json={"paused": False}).json()["status"] == "active"
    assert user.get("/api/stocks/account").json()["freeCash"] == 99000

    env.advance(seconds=1)
    out = user.delete(f"/api/stocks/rules/{dip['id']}").json()
    assert out["status"] == "stopped" and out["valueUsd"] is None and out["holdings"] == [] and out["lots"] == []
    assert out["nextCheckAt"] is None
    e = activity(user)[0]
    assert e["kind"] == "subscription_stopped" and e["title"] == "Stopped Buy the SPY dip"
    assert e["detail"] == ("Nothing was sold: its shares stay in your paper account and are yours to sell by hand, "
                           "and its cash is free stock cash again. Its stop-loss no longer watches them.")
    assert user.get("/api/stocks/account").json()["freeCash"] == 100000  # its money is free again
    assert error(user.patch(f"/api/stocks/rules/{dip['id']}", json={"paused": True})) == (
        "stopped", "Buy the SPY dip has stopped. Make a new rule in Strategies.")
    assert user.delete(f"/api/stocks/rules/{dip['id']}").json()["status"] == "stopped"  # once
    assert len([e for e in activity(user) if e["kind"] == "subscription_stopped"]) == 1

    env.advance(seconds=1)
    user.delete(f"/api/stocks/rules/{take['id']}")
    assert activity(user)[0]["detail"] == "Nothing was sold: your shares stay as they are."
    assert [(r["id"], r["status"]) for r in rules(user)] == [(take["id"], "stopped"), (dip["id"], "stopped")]

    mix = user.post("/api/stocks/subscriptions", json={"mix": "stocks-steady", "allocationUsd": 1000}).json()
    for r in (user.patch(f"/api/stocks/rules/{mix['id']}", json={"paused": True}),
              user.delete(f"/api/stocks/rules/{mix['id']}"),
              env.device_client().delete(f"/api/stocks/rules/{take['id']}")):
        assert r.status_code == 404 and error(r) == ("not_found", "We couldn't find that stock rule.")


def test_a_paused_rule_skips_its_waiting_trade(env: Env, user: TestClient) -> None:
    dip = started(user, env, DIP)
    with env.session() as s:  # a trade waiting for your OK (part 4 raises these)
        s.add(StockRebalance(id="rb-1", subscription_id=dip["id"], user_key=key_of(user), created_at=env.clock.now(),
                             expires_at=env.clock.now(), why="Your rule.", targets={}, legs=[], mode="approve",
                             status="waiting"))
        s.commit()
    assert rule_of(user, dip["id"])["waitingRebalanceId"] == "rb-1"
    user.patch(f"/api/stocks/rules/{dip['id']}", json={"paused": True})
    rb = user.get("/api/stocks/rebalances").json()["rebalances"][0]
    assert rb["kind"] == "rule" and rb["mixName"] == "Buy the SPY dip"
    assert rb["status"] == "skipped" and rb["statusReason"] == "Skipped when you paused the rule."
    assert rule_of(user, dip["id"])["waitingRebalanceId"] is None


def test_the_admin_halts_one_kind_of_rule(env: Env, user: TestClient) -> None:
    started(user, env, DIP)
    r = env.client.post("/api/admin/strategies/rule:buy_the_dip/halt", headers=ADMIN, json={"halted": True})
    assert r.status_code == 200
    msg = user.get("/api/inbox").json()[0]
    assert msg["body"].startswith("Buy the dip (stock rules) is on hold for everyone while we check it.")
    assert error(start(user, env, DIP)) == ("strategy_halted", stockrules.HALTED)
    started(user, env, TAKE)  # another kind of rule
    assert env.client.post("/api/admin/strategies/rule:nope/halt", headers=ADMIN,
                           json={"halted": True}).status_code == 404


# --- deciding and trading: engine-stocks' work list, its decisions, and the trades they raise ---

FLAT = [600.0] * 20  # SPY's closes before the tests' looks: a high of $600 over the last 20 trading days


def waiting(user: TestClient) -> list[dict[str, Any]]:
    return user.get("/api/stocks/rebalances?status=waiting").json()["rebalances"]  # type: ignore[no-any-return]


def approve(user: TestClient, rb_id: str) -> dict[str, Any]:
    r = user.post(f"/api/stocks/rebalances/{rb_id}/approve")
    assert r.status_code == 200, r.text
    out: dict[str, Any] = r.json()
    return out


def price(env: Env, symbol: str, usd: str) -> None:
    """The price Alpaca fills at and quotes now."""
    env.alpaca.prices[symbol] = Decimal(usd)
    stocks.get_stocks()._quotes.pop(symbol, None)


def test_a_dip_buy_then_its_stop_loss_end_to_end(env: Env, user: TestClient) -> None:
    dip = started(user, env, DIP)
    at(env, 30, 9, 45, month=11)
    assert rule_round(env, {"SPY": FLAT + [560]})["work"] == []  # open, but before 10:00
    at(env, 30, 10, 5, month=11)
    price(env, "SPY", "560")
    got = rule_round(env, {"SPY": FLAT + [560]})
    job = got["work"][0]
    assert job["kind"] == "rule" and job["id"] == dip["id"] and job["asOf"] == "2026-11-27"
    assert job["rule"] == {"template": "buy_the_dip", "symbols": ["SPY"], "params": dip["params"],
                           "since": "2026-11-30"}
    assert job["state"] == {} and job["facts"] == {"cash": 1000.0, "shares": {}, "fills": []}
    assert got["decisions"][0]["actions"] == [
        {"symbol": "SPY", "side": "buy", "usd": 250.0, "qty": None, "lots": None, "pct": None, "label": "dip buy",
         "why": "SPY closed at $560.00, 6.7% below its high of $600.00 over the last 20 trading days.",
         "ref": ["2026-11-27", 560.0]}]
    assert got["result"] == {"applied": 1, "dropped": 0}
    assert rule_round(env, {"SPY": FLAT + [560]})["work"] == []  # once a session

    rb = waiting(user)[0]
    why = ("Your rule “Buy the SPY dip”: dip buy. SPY closed at $560.00, 6.7% below its high of $600.00 over the "
           "last 20 trading days.")
    assert rb["kind"] == "rule" and rb["mixName"] == "Buy the SPY dip" and rb["why"] == why
    assert rb["mode"] == "approve" and rb["expiresAt"] == "2026-11-30T20:45:00Z"
    assert [(leg["symbol"], leg["side"], leg["usd"], leg["qty"]) for leg in rb["legs"]] == [("SPY", "buy", 250, None)]
    assert rule_of(user, dip["id"])["waitingRebalanceId"] == rb["id"]
    inbox = user.get("/api/inbox").json()[0]
    assert inbox["title"] == "Buy the SPY dip wants to trade" and inbox["body"] == f"{why} Approve by 3:45 pm ET today."
    e = activity(user)[0]
    assert e["title"] == "Asked for your OK: Buy the SPY dip wants to trade"
    assert e["detail"] == "Buy about $250.00 of SPY. It can be approved until 3:45 pm ET today."

    done = approve(user, rb["id"])
    assert done["status"] == "done" and [leg["status"] for leg in done["legs"]] == ["filled"]
    bought = activity(user)[0]
    assert bought["kind"] == "stock_buy" and bought["title"] == "Bought $250.00 of SPY"
    assert bought["detail"].endswith(" Buy the SPY dip: dip buy.") and bought["why"] == why
    assert activity(user)[1]["title"] == "You approved: Buy the SPY dip trade"
    assert activity(user)[1]["detail"] == "Buy about $250.00 of SPY."  # one buy: no "sells go first"
    rule = rule_of(user, dip["id"])
    assert rule["cashUsd"] == 750 and rule["lastTradeAt"] == rb["createdAt"]
    assert rule["lots"] == [{"symbol": "SPY", "qty": 0.446428571, "buyPrice": 560.0, "boughtOn": "2026-11-30",
                             "stopPrice": 504.0, "takeProfitPrice": None}]

    at(env, 1, 10)  # Tuesday, on Monday's close: past the stop-loss (a further dip buy too: the exit wins)
    price(env, "SPY", "500")
    got = rule_round(env, {"SPY": FLAT + [560, 500]})
    facts_now = got["work"][0]["facts"]
    assert facts_now["cash"] == 750.0 and facts_now["shares"] == {"SPY": 0.446428571}
    assert [(f["side"], f["qty"], f["price"], f["day"], f["ref"]) for f in facts_now["fills"]] == [
        ("buy", 0.446428571, 560.0, "2026-11-30", ["2026-11-27", 560.0])]
    (action,) = got["decisions"][0]["actions"]
    assert (action["side"], action["qty"], action["lots"], action["label"]) == (
        "sell", 0.446428571, [facts_now["fills"][0]["id"]], "stop-loss")
    rb = waiting(user)[0]
    assert rb["why"] == ("Your rule “Buy the SPY dip”: stop-loss. SPY closed at $500.00, 10.7% below the $560.00 it "
                         "was bought at.")
    assert [(leg["side"], leg["usd"], leg["qty"]) for leg in rb["legs"]] == [("sell", 223.21, 0.446428571)]
    approve(user, rb["id"])
    sold = activity(user)[0]
    assert sold["kind"] == "stock_sell" and sold["title"] == "Sold $223.21 of SPY"
    assert sold["detail"].endswith(" Buy the SPY dip: stop-loss.") and sold["why"] == rb["why"]
    rule = rule_of(user, dip["id"])
    assert rule["lots"] == [] and rule["cashUsd"] == 973.21  # the money is back in the rule
    assert rule["holdings"] == [{"symbol": "SPY", "qty": 0.0, "valueUsd": 0.0}]
    assert user.get("/api/stocks/account").json()["freeCash"] == 99000  # its money stays kept for it


def test_auto_trade_places_at_once_and_waits_without_the_permission(env: Env, user: TestClient) -> None:
    take_quiz(user, QUIZ_EXPERIENCED)
    assert user.post("/api/permission/grant", json={}).status_code == 200
    dip = started(user, env, DIP, mode="auto")
    at(env, 30, 10, month=11)
    price(env, "SPY", "560")
    rule_round(env, {"SPY": FLAT + [560]})
    assert waiting(user) == []
    rb = user.get("/api/stocks/rebalances").json()["rebalances"][0]
    assert rb["kind"] == "rule" and rb["mode"] == "auto" and rb["status"] == "done"
    assert [(leg["side"], leg["status"]) for leg in rb["legs"]] == [("buy", "filled")]
    assert len(rule_of(user, dip["id"])["lots"]) == 1

    user.post("/api/permission/revoke")
    at(env, 1, 10)
    price(env, "SPY", "500")
    rule_round(env, {"SPY": FLAT + [560, 500]})
    rb = waiting(user)[0]  # the stop-loss sale waits for your OK
    assert rb["mode"] == "approve" and rb["legs"][0]["side"] == "sell"
    assert rb["statusReason"] == "Auto-trade needs the auto-trading permission, so this waits for your OK."
    assert rule_of(user, dip["id"])["mode"] == "auto"


def test_a_trade_expires_or_is_skipped_and_the_rule_looks_again(env: Env, user: TestClient) -> None:
    started(user, env, DIP)
    at(env, 30, 10, month=11)
    rule_round(env, {"SPY": FLAT + [560]})
    rb = waiting(user)[0]
    at(env, 30, 15, 45, month=11)
    assert rule_round(env, {"SPY": FLAT + [560]})["work"] == []  # the window has closed
    scheduler.run_job("stock_mixes", env.clock.now())
    assert waiting(user) == []
    expired = "This trade expired at 3:45 pm ET. The rule looks again after the next close."
    assert error(user.post(f"/api/stocks/rebalances/{rb['id']}/approve")) == ("already_expired", expired)
    e = activity(user)[0]
    assert e["kind"] == "approval_expired" and e["title"] == "Expired: Buy the SPY dip trade"
    msg = user.get("/api/inbox").json()[0]
    assert msg["title"] == "Buy the SPY dip's trade expired"
    assert msg["body"] == ("It wasn't approved by 3:45 pm ET, so nothing was traded. Buy the SPY dip looks again "
                           "after the next close.")

    at(env, 1, 10)  # still that low: the buy that wasn't made is asked again
    got = rule_round(env, {"SPY": FLAT + [560, 555]})
    assert got["decisions"][0]["actions"][0]["usd"] == 250.0
    rb = waiting(user)[0]
    out = user.post(f"/api/stocks/rebalances/{rb['id']}/skip").json()
    assert out["status"] == "skipped" and out["statusReason"] == "You skipped it."
    e = activity(user)[0]
    assert e["title"] == "You skipped: Buy the SPY dip trade"
    assert e["detail"] == "Nothing was traded. Buy the SPY dip looks again after the next close."
    assert error(user.post(f"/api/stocks/rebalances/{rb['id']}/approve")) == ("already_skipped", "You skipped it.")
    at(env, 2, 10)
    assert len(rule_round(env, {"SPY": FLAT + [560, 555, 550]})["work"]) == 1


def test_the_work_list_leaves_out_what_mustnt_trade(env: Env, user: TestClient) -> None:
    dip = started(user, env, DIP)
    at(env, 30, 10, month=11)

    def listed() -> list[str]:
        r = env.client.get("/api/internal/strategies/stock-mix/work", headers=ENGINE)
        return [j["id"] for j in r.json()["subscriptions"]]

    assert listed() == [dip["id"]]
    user.patch(f"/api/stocks/rules/{dip['id']}", json={"paused": True})
    assert listed() == []
    user.patch(f"/api/stocks/rules/{dip['id']}", json={"paused": False})
    user.post("/api/me/pause")
    assert listed() == []
    user.post("/api/me/resume")
    env.client.post("/api/admin/kill-switch", headers=ADMIN, json={"on": True})
    assert listed() == []
    env.client.post("/api/admin/kill-switch", headers=ADMIN, json={"on": False})
    env.client.post("/api/admin/strategies/rule:buy_the_dip/halt", headers=ADMIN, json={"halted": True})
    assert listed() == []
    env.client.post("/api/admin/strategies/rule:buy_the_dip/halt", headers=ADMIN, json={"halted": False})
    assert listed() == [dip["id"]]
    rule_round(env, {"SPY": FLAT + [560]})
    assert len(waiting(user)) == 1
    at(env, 1, 10)
    assert listed() == []  # a trade still waits (from yesterday's window, until it is over)
    scheduler.run_job("stock_mixes", env.clock.now())  # it expires
    assert listed() == [dip["id"]]


def test_a_take_profit_rule_on_an_account_that_cant_be_read_waits(env: Env, user: TestClient) -> None:
    sign_in(env, user)
    own = env.oauth.accounts["token-abc"]
    take = started(user, env, TAKE)
    dip = started(user, env, DIP)  # a rule that buys needs no read of the account to be listed
    at(env, 30, 10, month=11)
    own.down = True
    stocks.get_stocks().forget_holdings(f"own:{key_of(user)}")
    got = rule_round(env, {"SPY": FLAT + [560]})
    assert [j["id"] for j in got["work"]] == [dip["id"]]
    own.down = False
    got = rule_round(env, {"SPY": FLAT + [560]})
    assert [j["id"] for j in got["work"]] == [take["id"]]
    assert got["work"][0]["facts"] == {"fills": [], "yours": {"SPY": {"qty": 0.0, "paid": None}}}
    assert got["decisions"][0]["actions"] == [] and got["result"] == {"applied": 1, "dropped": 0}  # state only
    with env.session() as s:
        row = s.get(StockSubscription, take["id"])
        assert row is not None and row.last_session == "2026-11-30" and row.state == {"SPY": {"seen": [
            "2026-11-27", 560.0]}}


def bought_dip(env: Env, user: TestClient, rule: dict[str, Any] | None = None) -> dict[str, Any]:
    """A Buy the dip rule on SPY whose Monday dip buy ($250 at $560) has filled."""
    dip = started(user, env, rule or DIP)
    at(env, 30, 10, month=11)
    price(env, "SPY", "560")
    rule_round(env, {"SPY": FLAT + [560]})
    approve(user, waiting(user)[0]["id"])
    return dip


def test_one_trade_a_session_sells_first_then_buys(env: Env, user: TestClient) -> None:
    dip = bought_dip(env, user, {**DIP, "symbols": ["SPY", "BND"]})
    at(env, 1, 10)
    price(env, "SPY", "500")
    got = rule_round(env, {"SPY": FLAT + [560, 500], "BND": [72.0] * 21 + [68]})
    assert [(a["symbol"], a["side"], a["label"]) for a in got["decisions"][0]["actions"]] == [
        ("SPY", "sell", "stop-loss"), ("BND", "buy", "dip buy")]
    rb = waiting(user)[0]
    assert [(leg["symbol"], leg["side"], leg["usd"]) for leg in rb["legs"]] == [
        ("SPY", "sell", 223.21), ("BND", "buy", 187.5)]
    assert rb["why"] == ("Your rule “Buy the SPY and BND dip”: stop-loss. SPY closed at $500.00, 10.7% below the "
                         "$560.00 it was bought at. Dip buy. BND closed at $68.00, 5.6% below its high of $72.00 "
                         "over the last 20 trading days.")
    out = approve(user, rb["id"])
    assert out["status"] == "done" and [leg["status"] for leg in out["legs"]] == ["filled", "filled"]
    rule = rule_of(user, dip["id"])
    assert [(lot["symbol"], lot["buyPrice"]) for lot in rule["lots"]] == [("BND", 72.0)]
    assert rule["cashUsd"] == 785.71  # 750 + 223.21 from the sale - 187.50 for the buy


def test_a_split_moves_the_stop_loss_and_sells_nothing(env: Env, user: TestClient) -> None:
    dip = bought_dip(env, user)
    at(env, 1, 10)  # SPY split 4 for 1: Alpaca's closes are all a quarter of what they were
    got = rule_round(env, {"SPY": [150.0] * 20 + [140, 139]})
    assert got["decisions"][0]["actions"] == []
    assert got["decisions"][0]["state"]["SPY"]["splits"] == [
        {"day": "2026-11-27", "asOf": "2026-11-30", "ratio": 0.25, "close": 560.0}]
    lot = rule_of(user, dip["id"])["lots"][0]
    assert (lot["buyPrice"], lot["stopPrice"]) == (560.0, 126.0)  # what you paid; the stop-loss in today's prices


def test_a_part_filled_stop_loss_keeps_the_rest_of_the_lot_open(env: Env, user: TestClient) -> None:
    dip = bought_dip(env, user)
    at(env, 1, 10)
    price(env, "SPY", "500")
    env.alpaca.auto_fill = False
    rule_round(env, {"SPY": FLAT + [560, 500]})
    rb = approve(user, waiting(user)[0]["id"])
    assert rb["status"] == "placing"
    env.alpaca.fill(env.alpaca.placed[-1][0], qty="0.2", status="canceled")  # the rest cancelled at the close
    scheduler.run_job("stock_mixes", env.clock.now())
    out = user.get("/api/stocks/rebalances").json()["rebalances"][0]
    assert out["status"] == "done" and out["legs"][0]["status"] == "canceled"
    sold = activity(user)[0]
    assert sold["title"] == "Sold $100.00 of SPY"
    assert sold["detail"].endswith("the rest was cancelled. Buy the SPY dip: stop-loss.")
    rule = rule_of(user, dip["id"])
    assert [(lot["qty"], lot["buyPrice"]) for lot in rule["lots"]] == [(0.246428571, 560.0)]
    assert rule["cashUsd"] == 850

    at(env, 2, 10)  # still past it: the rest is sold
    env.alpaca.auto_fill = True
    got = rule_round(env, {"SPY": FLAT + [560, 500, 495]})
    assert got["decisions"][0]["actions"][0]["qty"] == 0.246428571
    approve(user, waiting(user)[0]["id"])
    assert rule_of(user, dip["id"])["lots"] == []


def test_your_limit_refuses_a_stop_loss_sale_and_it_is_asked_again(env: Env, user: TestClient) -> None:
    bought_dip(env, user)
    user.put("/api/me/limits", json={"maxPerTradeUsd": 200})
    at(env, 1, 10)
    price(env, "SPY", "500")
    rule_round(env, {"SPY": FLAT + [560, 500]})
    out = approve(user, waiting(user)[0]["id"])
    assert out["status"] == "failed" and out["legs"][0]["status"] == "refused"
    assert out["statusReason"] == "1 of its 1 trades was not made: It's over your limit of $200.00 per trade."
    e = activity(user)[0]
    assert e["kind"] == "blocked" and e["title"] == "Not traded: sell about $223.21 of SPY"
    assert e["detail"] == "It's over your limit of $200.00 per trade. Buy the SPY dip: stop-loss."
    assert e["why"] == out["why"]
    at(env, 2, 10)
    got = rule_round(env, {"SPY": FLAT + [560, 500, 498]})
    assert got["decisions"][0]["actions"][0]["label"] == "stop-loss" and len(waiting(user)) == 1


def test_a_decision_from_other_facts_or_with_bad_actions(env: Env, user: TestClient) -> None:
    dip = started(user, env, {**DIP, "symbols": ["SPY", "BND"]})
    at(env, 30, 10, month=11)
    job = env.client.get("/api/internal/strategies/stock-mix/work", headers=ENGINE).json()["subscriptions"][0]

    def post(**kw: Any) -> httpx.Response:
        d = {"subscriptionId": dip["id"], "rev": job["rev"], "state": {"SPY": {"seen": ["2026-11-27", 560.0]}},
             "targets": None, "reason": None, "actions": [], "at": env.clock.now().isoformat(), **kw}
        return env.client.post("/api/internal/decisions", headers=ENGINE, json={"decisions": [d]})

    buy = {"symbol": "SPY", "side": "buy", "usd": 250.0, "qty": None, "lots": None, "pct": None, "label": "dip buy",
           "why": "SPY closed at $560.00.", "ref": ["2026-11-27", 560.0]}
    assert post(actions=[{**buy, "qty": 1}]).json()["error"] == {
        "code": "bad_actions", "message": "A buy has usd and ref only."}
    assert post(actions=[{**buy, "side": "sell", "usd": None, "ref": None, "qty": 1}]).json()["error"][
        "message"] == "A sell by shares names its lots."
    assert post(targets={"SPY": 1.0}, reason="x", actions=[buy]).json()["error"]["code"] == "bad_actions"
    assert post(targets={"SPY": 1.0}, reason="A mix's decision.", actions=None).json() == {"applied": 0, "dropped": 1}
    assert post(rev="0" * 16, actions=[buy]).json() == {"applied": 0, "dropped": 1}  # made from other facts
    run_fill(env, dip["id"], "BND", "buy", "1", "72")  # a fill since: the facts changed
    assert post(actions=[buy]).json() == {"applied": 0, "dropped": 1}
    assert waiting(user) == []

    job = env.client.get("/api/internal/strategies/stock-mix/work", headers=ENGINE).json()["subscriptions"][0]
    strays = [{**buy, "symbol": "VXUS"}, buy, {**buy, "usd": 99.0},  # not watched; a second one for SPY
              {**buy, "symbol": "BND", "side": "sell", "usd": None, "ref": None, "qty": 1, "lots": ["nope"]}]
    assert post(rev=job["rev"], actions=strays).json() == {"applied": 1, "dropped": 0}
    rb = waiting(user)[0]
    assert [(leg["symbol"], leg["side"], leg["usd"]) for leg in rb["legs"]] == [("SPY", "buy", 250)]
    assert post(rev=job["rev"], actions=[buy]).json() == {"applied": 0, "dropped": 1}  # once a session

    crypto = {"subscriptionId": "not-a-stock-run", "rev": "x", "state": {}, "actions": [buy],
              "at": env.clock.now().isoformat()}
    assert env.client.post("/api/internal/decisions", headers=ENGINE,
                           json={"decisions": [crypto]}).json() == {"applied": 0, "dropped": 1}


def test_take_profit_sells_its_percent_of_your_shares_when_sent(env: Env, user: TestClient) -> None:
    other = env.device_client()
    for c in (user, other):
        take_quiz(c, QUIZ_EXPERIENCED)  # Standard: more than one hand trade a day in a holding
    at(env, 30, 9, 40, month=11)
    order(user, "SPY", "buy", 1200)  # 2 shares at $600
    order(other, "SPY", "buy", 600)  # another customer's share
    take = started(user, env, TAKE)
    at(env, 1, 10)  # made while the market was open: its first look is the next day's, on Monday's close
    price(env, "SPY", "730")
    got = rule_round(env, {"SPY": FLAT + [730]})
    assert got["work"][0]["facts"] == {"fills": [], "yours": {"SPY": {"qty": 2.0, "paid": 600.0}}}
    rb = waiting(user)[0]
    assert rb["why"] == ("Your rule “Take profit on SPY at +20%”: take profit. SPY closed at $730.00, 21.7% above "
                         "the $600.00 you paid.")
    assert [(leg["side"], leg["usd"], leg["qty"]) for leg in rb["legs"]] == [("sell", 365, 0.5)]  # an estimate

    order(user, "SPY", "sell", 730)  # you sold 1 by hand before you approved
    approve(user, rb["id"])
    assert env.alpaca.placed[-1][4] == Decimal("0.25")  # 25% of your shares now: never the other customer's
    sold = activity(user)[0]
    assert sold["title"] == "Sold $182.50 of SPY"
    assert sold["detail"].endswith(" Take profit on SPY at +20%: take profit.")
    assert env.alpaca.held["SPY"] == Decimal("1.75")  # your 0.75 and their 1
    assert rule_of(user, take["id"])["yourShares"] == [{"symbol": "SPY", "qty": 0.75}]


def test_a_trailing_stop_never_sells_a_books_or_another_customers_shares(env: Env, user: TestClient) -> None:
    other = env.device_client()
    for c in (user, other):
        take_quiz(c, QUIZ_EXPERIENCED)
    at(env, 30, 9, 40, month=11)
    order(user, "SPY", "buy", 1200)  # 2 shares at $600
    order(other, "SPY", "buy", 600)
    dip = started(user, env, DIP)
    run_fill(env, dip["id"], "SPY", "buy", "0.5", "600")  # the dip rule's book: never yours
    user.patch(f"/api/stocks/rules/{dip['id']}", json={"paused": True})
    trail = started(user, env, {"template": "trailing_stop", "symbols": ["SPY"]})
    at(env, 1, 10)  # made while the market was open: its first look is the next day's
    assert rule_round(env, {"SPY": FLAT + [600]})["decisions"][0]["actions"] == []  # its high starts here
    at(env, 2, 10)
    price(env, "SPY", "530")
    got = rule_round(env, {"SPY": FLAT + [600, 530]})
    assert got["decisions"][0]["actions"][0]["pct"] == 100
    assert got["decisions"][0]["actions"][0]["why"] == ("SPY closed at $530.00, 11.7% below $600.00, its highest "
                                                        "close since Nov 30.")
    rb = waiting(user)[0]
    assert rb["mixName"] == "Trailing stop on SPY at 10%" and rb["legs"][0]["qty"] == 2

    env.alpaca.auto_fill = False
    order(user, "SPY", "sell", 265)  # your hand sell of half a share, still waiting
    approve(user, rb["id"])
    assert env.alpaca.placed[-1][4] == Decimal("1.5")  # all your shares, less your waiting sell
    env.alpaca.fill_all()
    scheduler.run_job("stock_mixes", env.clock.now())
    assert env.alpaca.held["SPY"] == Decimal("1.5")  # the other customer's 1 and the dip rule's 0.5
    assert rule_of(user, trail["id"])["yourShares"] == [{"symbol": "SPY", "qty": 0.0}]
    assert rule_of(user, dip["id"])["holdings"][0]["qty"] == 0.5


# --- a rule's book, its open buys, and the facts it is decided on ---

def test_a_rules_book_lots_and_facts(env: Env, user: TestClient) -> None:
    at(env, 30, 11, month=11)
    dip = started(user, env, {**DIP, "params": {"stopLossPct": 10, "takeProfitPct": 20}})
    take = started(user, env, TAKE)
    b1 = run_fill(env, dip["id"], "SPY", "buy", "0.5", "600", ref=["2026-11-27", 599.5])
    env.advance(seconds=20)
    b2 = run_fill(env, dip["id"], "SPY", "buy", "0.25", "560", ref=["2026-11-27", 560])
    rule = rule_of(user, dip["id"])
    assert rule["holdings"] == [{"symbol": "SPY", "qty": 0.75, "valueUsd": 450.0}]  # at $600 now
    assert rule["cashUsd"] == 560 and rule["valueUsd"] == 1010
    exits = {"stopPrice": 528.0, "takeProfitPrice": 704.0}  # both from the $586.67 average paid
    assert rule["lots"] == [
        {"symbol": "SPY", "qty": 0.5, "buyPrice": 600.0, "boughtOn": "2026-11-30"} | exits,
        {"symbol": "SPY", "qty": 0.25, "buyPrice": 560.0, "boughtOn": "2026-11-30"} | exits]
    assert rule["lastTradeAt"] == "2026-11-30T16:00:20Z"
    assert rule_of(user, take["id"])["yourShares"] == [{"symbol": "SPY", "qty": 0.0}]  # the book's, never yours
    save_fixture("stock-rules", {"rules": [rule]})  # one shape of params (TS types a mixed list's params as a union)
    assert facts(env, dip["id"]) == {"cash": 560.0, "shares": {"SPY": 0.75}, "fills": [
        {"id": b1, "symbol": "SPY", "side": "buy", "qty": 0.5, "price": 600.0, "day": "2026-11-30",
         "ref": ["2026-11-27", 599.5]},
        {"id": b2, "symbol": "SPY", "side": "buy", "qty": 0.25, "price": 560.0, "day": "2026-11-30",
         "ref": ["2026-11-27", 560.0]}]}

    env.advance(seconds=20)
    s1 = run_fill(env, dip["id"], "SPY", "sell", "0.5", "540", lots=[b1], filled="0.2")  # a part fill
    got = facts(env, dip["id"])
    assert got["cash"] == 668.0 and got["shares"] == {"SPY": 0.55}
    assert got["fills"][-1] == {"id": s1, "symbol": "SPY", "side": "sell", "qty": 0.2, "price": 540.0,
                                "day": "2026-11-30", "lots": [b1]}
    assert [(lot["qty"], lot["buyPrice"]) for lot in rule_of(user, dip["id"])["lots"]] == [(0.3, 600.0), (0.25, 560.0)]

    env.alpaca.held["SPY"] -= Decimal("0.15")  # sold outside Osprey (Alpaca's dashboard)
    env.advance(seconds=20)
    scheduler.run_job("stock_mix_checks", env.clock.now())
    assert facts(env, dip["id"])["shares"] == {"SPY": 0.4}
    assert [lot["qty"] for lot in rule_of(user, dip["id"])["lots"]] == [0.3, 0.1]  # trimmed from the newest
    note = next(e for e in activity(user) if e["title"] == "Buy the SPY dip: book trimmed")
    assert note["detail"] == ("The paper account held 0.15 SPY fewer than the books of its stock mixes and rules "
                              "(traded outside Osprey), so Buy the SPY dip's book now holds 0.15 SPY less.")

    env.alpaca.prices["SPY"] = Decimal("300")  # far past any mix's loss limit
    env.advance(seconds=20)
    scheduler.run_job("stock_mix_checks", env.clock.now())
    assert rule_of(user, dip["id"])["status"] == "active"  # a rule has its stop-losses, not a loss limit


# --- your shares, for Take profit and Trailing stop ---

def test_yours_on_the_shared_demo_account(env: Env, user: TestClient) -> None:
    at(env, 30, 11, month=11)
    other = env.device_client()
    for c in (user, other):
        take_quiz(c, QUIZ_EXPERIENCED)  # Standard: more than one trade a day in a holding
    order(user, "SPY", "buy", 1200)  # 2 shares at $600
    order(other, "SPY", "buy", 600)  # another customer's share
    dip = started(user, env, DIP)
    run_fill(env, dip["id"], "SPY", "buy", "0.5", "600")  # the rule's book: never yours
    take = started(user, env, TAKE)
    assert facts(env, take["id"]) == {"fills": [], "yours": {"SPY": {"qty": 2.0, "paid": 600.0}}}
    rule = rule_of(user, take["id"])
    assert rule["yourShares"] == [{"symbol": "SPY", "qty": 2.0}]
    save_fixture("stock-rule", rule)

    env.alpaca.prices["SPY"] = Decimal("660")
    env.advance(seconds=20)
    order(user, "SPY", "buy", 660)  # 1 more at $660
    order(user, "SPY", "sell", 660)  # 1 sold: first in, first out, so one bought at $600
    assert facts(env, take["id"])["yours"] == {"SPY": {"qty": 2.0, "paid": 630.0}}

    at(env, 30, 17, month=11)  # closed: sells wait for the open
    order(user, "SPY", "sell", 330)  # half a share, waiting
    assert facts(env, take["id"])["yours"]["SPY"]["qty"] == 1.5  # not counted twice with your waiting sell
    assert rule_of(user, take["id"])["yourShares"] == [{"symbol": "SPY", "qty": 1.5}]
    order(other, "SPY", "sell", 660)  # their share, waiting
    env.alpaca.held["SPY"] -= Decimal("0.5")  # and half a share sold outside Osprey
    stocks.get_stocks().forget_holdings("osprey")
    assert facts(env, take["id"])["yours"]["SPY"]["qty"] == 1.0  # never more than the free shares

    user.delete(f"/api/stocks/rules/{dip['id']}")  # its half share becomes yours
    assert facts(env, take["id"])["yours"] == {"SPY": {"qty": 1.5, "paid": 624.0}}


def test_yours_on_your_own_account(env: Env, user: TestClient) -> None:
    sign_in(env, user)
    own = env.oauth.accounts["token-abc"]
    own.held["AAPL"], own.cost["AAPL"] = Decimal("5"), Decimal("750")  # bought outside Osprey at $150
    take_quiz(user, QUIZ_EXPERIENCED)
    take = started(user, env, {**TAKE, "symbols": ["AAPL", "SPY"]})
    assert take["owner"] == "own" and take["ownerName"] == "Your own paper account"
    assert take["yourShares"] == [{"symbol": "AAPL", "qty": 5.0}, {"symbol": "SPY", "qty": 0.0}]
    assert facts(env, take["id"])["yours"] == {"AAPL": {"qty": 5.0, "paid": 150.0}, "SPY": {"qty": 0.0, "paid": None}}

    dip = started(user, env, {**DIP, "symbols": ["AAPL"], "allocationUsd": 500})  # Standard: single stocks
    run_fill(env, dip["id"], "AAPL", "buy", "2", "200")  # the rule's book holds 2 of the 7
    got = facts(env, take["id"])["yours"]["AAPL"]
    assert got["qty"] == 5.0 and got["paid"] == pytest.approx(1150 / 7)  # Alpaca's average price

    at(env, 30, 11, month=11)
    order(user, "AAPL", "buy", 400)  # 2 at $200, through Osprey
    got = facts(env, take["id"])["yours"]["AAPL"]
    assert got["qty"] == 7.0 and got["paid"] == 200.0  # never below Alpaca's average ($172.22): only ever waits
    own.held["AAPL"] -= 5  # the 5 bought outside Osprey sold there too: your Osprey orders explain your 2
    own.cost["AAPL"] -= 750
    stocks.get_stocks().forget_holdings(f"own:{key_of(user)}")
    assert facts(env, take["id"])["yours"]["AAPL"] == {"qty": 2.0, "paid": 200.0}

    held = dict(own.held)
    assert user.delete("/api/brokers/alpaca").status_code == 200  # disconnecting stops the rules on it
    for r in rules(user):
        assert r["status"] == "stopped" and r["pausedReason"] == "disconnected" and r["yourShares"] == []
    assert own.held == held  # nothing sold


def test_what_you_paid_never_comes_from_another_paper_account_or_old_orders(env: Env, user: TestClient) -> None:
    sign_in(env, user)
    take_quiz(user, QUIZ_EXPERIENCED)
    at(env, 30, 11, month=11)
    env.oauth.accounts["token-abc"].prices["AAPL"] = Decimal("200")
    order(user, "AAPL", "buy", 1000)  # 5 at $200 in your first paper account
    assert user.delete("/api/brokers/alpaca").status_code == 200
    env.advance(seconds=60)
    sign_in(env, user, code="xyz")  # another paper account, holding 5 bought there at $150
    other = env.oauth.accounts["token-xyz"]
    other.held["AAPL"], other.cost["AAPL"], other.prices["AAPL"] = Decimal("5"), Decimal("750"), Decimal("150")
    stocks.get_stocks().forget_holdings(f"own:{key_of(user)}")
    take = started(user, env, {**TAKE, "symbols": ["AAPL"]})
    assert facts(env, take["id"])["yours"] == {"AAPL": {"qty": 5.0, "paid": 150.0}}  # only orders since connecting
    other.cost["AAPL"], other.prices["AAPL"] = Decimal("1500"), Decimal("300")  # or bought there at $300
    stocks.get_stocks().forget_holdings(f"own:{key_of(user)}")
    assert facts(env, take["id"])["yours"] == {"AAPL": {"qty": 5.0, "paid": 300.0}}
    at(env, 1, 11)
    assert rule_round(env, {"AAPL": [300.0] * 30})["decisions"][0]["actions"] == []
    assert waiting(user) == []

    # Sold and bought again outside Osprey, at $180: your Osprey order at $100 no longer says what you paid.
    other.prices["AAPL"] = Decimal("100")
    order(user, "AAPL", "buy", 1000)  # 10 at $100
    other.held["AAPL"], other.cost["AAPL"], other.prices["AAPL"] = Decimal("10"), Decimal("1800"), Decimal("180")
    stocks.get_stocks().forget_holdings(f"own:{key_of(user)}")
    assert facts(env, take["id"])["yours"] == {"AAPL": {"qty": 10.0, "paid": 180.0}}


def test_take_profit_waits_on_demo_once_the_rule_has_seen_a_split(env: Env, user: TestClient) -> None:
    at(env, 30, 11, month=11)
    take_quiz(user, QUIZ_EXPERIENCED)
    order(user, "SPY", "buy", 1200)  # 2 shares at $600
    take = started(user, env, TAKE)
    assert facts(env, take["id"])["yours"] == {"SPY": {"qty": 2.0, "paid": 600.0}}
    with env.session() as s:  # the rule saw SPY split 2 for 1: your orders' counts and prices are the old ones
        run = s.get(StockSubscription, take["id"])
        assert run is not None
        run.state = {"SPY": {"seen": ["2026-11-27", 300.0], "from": "2026-11-27",
                             "splits": [{"day": "2026-11-26", "asOf": "2026-11-27", "ratio": 0.5, "close": 600.0}]}}
        s.commit()
    assert facts(env, take["id"])["yours"] == {"SPY": {"qty": 2.0, "paid": None}}


def test_a_rule_made_while_the_market_is_open_first_looks_the_next_day(env: Env, user: TestClient) -> None:
    take_quiz(user, QUIZ_EXPERIENCED)
    at(env, 30, 11, month=11)  # Monday, in the window
    price(env, "SPY", "600")
    params = {"usd": 100, "price": 540, "stopLossPct": 10}
    rule: dict[str, Any] = {"template": "buy_at_price", "symbols": ["SPY"], "params": params, "allocationUsd": 100}
    made = started(user, env, rule)
    assert made["nextCheckAt"] == "2026-12-01T15:00:00Z"  # Tuesday 10:00 New York
    # Friday's close was under your price, but SPY is at $600 now: it must not buy today on that close.
    assert rule_round(env, {"SPY": FLAT + [539]})["work"] == []
    assert waiting(user) == []

    at(env, 1, 7)  # made before the open: today's 10:00, on the last close (nothing has traded since)
    early = started(user, env, {**rule, "params": {**params, "price": 560}})
    assert early["nextCheckAt"] == "2026-12-01T15:00:00Z"
    at(env, 1, 9, 45)  # made after the open, before 10:00: the next day's look
    late = started(user, env, {**rule, "params": {**params, "price": 550}})
    assert late["nextCheckAt"] == "2026-12-02T15:00:00Z"
    at(env, 1, 10, 5)  # Tuesday, on Monday's close: above both prices, so nothing
    got = rule_round(env, {"SPY": FLAT + [539, 600]})
    assert [(j["id"], j["asOf"]) for j in got["work"]] == [(made["id"], "2026-11-30"), (early["id"], "2026-11-30")]
    assert [d["actions"] for d in got["decisions"]] == [[], []]
    assert waiting(user) == []


def test_a_take_profit_sale_counts_as_your_trade_but_a_books_never_does(env: Env, user: TestClient) -> None:
    at(env, 30, 11, month=11)  # Training wheels: one hand trade a day in each holding
    env.alpaca.held["SPY"], env.alpaca.cost["SPY"] = Decimal("2"), Decimal("1200")
    take = started(user, env, TAKE)
    dip = started(user, env, {**DIP, "symbols": ["BND"]})
    run_fill(env, take["id"], "SPY", "sell", "1", "600")
    run_fill(env, dip["id"], "BND", "buy", "5", "72")
    r = user.post("/api/stocks/orders", json={"symbol": "SPY", "side": "buy", "usd": 100})
    assert error(r)[0] == "one_a_day" and "you’ve traded SPY today" in error(r)[1]
    assert user.post("/api/stocks/orders", json={"symbol": "BND", "side": "buy", "usd": 100}).status_code == 200
