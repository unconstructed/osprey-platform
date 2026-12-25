"""A strategy's money: adding and taking out (crypto subscriptions, stock mixes, stock rules), and auto top-up."""

from decimal import Decimal
from typing import Any

import pytest
from conftest import Env, engine_round
from fastapi.testclient import TestClient
from test_stock_mixes import _market, at, bought, error, jobs, old_mixes, run_of, started, waiting  # noqa: F401
from test_stock_rules import DIP, TAKE, facts
from test_stock_rules import rule_of as stock_rule_of
from test_stock_rules import started as rule_started

from osprey_api import scheduler
from osprey_api.broker import BrokerError
from osprey_api.models import AutoTopUp, StockSubscription, Subscription
from osprey_api.money import moved_peak


def ok(r: Any) -> Any:
    assert r.status_code == 200, r.text
    return r.json()


def subscribe(user: TestClient, **body: Any) -> dict[str, Any]:
    out: dict[str, Any] = ok(user.post("/api/subscriptions", json={
        "strategy": "dip-buy-btc", "allocationUsd": 1000, "mode": "auto"} | body))
    return out


def sub_of(user: TestClient, sub_id: str) -> dict[str, Any]:
    return next(s for s in ok(user.get("/api/subscriptions")) if s["id"] == sub_id)


def edit(env: Env, sub_id: str, **values: Any) -> None:
    with env.session() as s:
        row = s.get(Subscription, sub_id)
        for k, v in values.items():
            setattr(row, k, v)
        s.commit()


def free_cash(user: TestClient) -> float:
    return float(ok(user.get("/api/account"))["free"]["cash"])


def next_top_up(env: Env) -> None:
    """Moves to the first due time (Monday 2026-12-07 12:00 UTC) and runs the job."""
    env.advance(days=7)
    scheduler.run_job("auto_top_ups", env.clock.now())


def test_a_peak_moves_in_step_with_the_money() -> None:
    assert moved_peak(100, 90, 180) == 200  # 10% down before, 10% down after
    assert moved_peak(100, 90, 45) == 50
    assert moved_peak(None, 90, 45) == 45 and moved_peak(100, None, 45) == 45 and moved_peak(100, 90, None) is None


def test_added_money_buys_toward_the_strategys_targets_and_never_sells(env: Env, user: TestClient) -> None:
    ok(user.post("/api/permission/grant"))
    sub = subscribe(user, strategy="own-mix", settings={"btcPct": 50, "ethPct": 0}, allocationUsd=1000)
    edit(env, sub["id"], targets={"BTC": 0.5})
    out = ok(user.patch(f"/api/subscriptions/{sub['id']}", json={"allocationUsd": 1500}))
    assert out["allocationUsd"] == 1500
    now = sub_of(user, sub["id"])
    assert now["sleeve"]["qty"].get("BTC", 0) > 0 and 700 < now["sleeve"]["cash"] < 800


def test_the_dip_buyer_keeps_added_money_as_cash(env: Env, user: TestClient) -> None:
    ok(user.post("/api/permission/grant"))
    sub = subscribe(user)
    edit(env, sub["id"], targets={"BTC": 0.5})
    ok(user.patch(f"/api/subscriptions/{sub['id']}", json={"allocationUsd": 1500}))
    assert sub_of(user, sub["id"])["sleeve"]["cash"] == 1500


def test_moving_money_keeps_the_fall_since_the_high(env: Env, user: TestClient) -> None:
    sub = subscribe(user)
    edit(env, sub["id"], peak_cents=125_000)  # 20% down
    ok(user.patch(f"/api/subscriptions/{sub['id']}", json={"allocationUsd": 500}))
    with env.session() as s:
        row = s.get(Subscription, sub["id"])
        assert row is not None and row.peak_cents == 62_500


def test_auto_top_up_adds_free_cash_every_week_once(env: Env, user: TestClient) -> None:
    sub = subscribe(user)
    assert sub["autoTopUp"] is None
    path = f"/api/subscriptions/{sub['id']}"
    out = ok(user.patch(path, json={"autoTopUp": {"usd": 50, "every": "week"}}))
    assert out["autoTopUp"] == {"usd": 50, "every": "week", "nextAt": "2026-12-07T12:00:00Z"}
    before = free_cash(user)
    next_top_up(env)
    scheduler.run_job("auto_top_ups", env.clock.now())  # not twice
    now = sub_of(user, sub["id"])
    assert now["allocationUsd"] == 1050 and free_cash(user) == before - 50
    assert now["autoTopUp"]["nextAt"] == "2026-12-14T12:00:00Z"
    assert ok(user.get("/api/activity"))[0]["title"] == "Topped up BTC dip buyer"
    out = ok(user.patch(path, json={"autoTopUp": {"usd": 20, "every": "month"}}))
    assert out["autoTopUp"]["nextAt"] == "2027-01-01T12:00:00Z"
    assert ok(user.patch(path, json={"mode": "approve"}))["autoTopUp"] is not None  # not sent: unchanged
    assert ok(user.patch(path, json={"autoTopUp": None}))["autoTopUp"] is None


def test_a_top_up_without_enough_cash_is_skipped_with_a_note(env: Env, user: TestClient) -> None:
    sub = subscribe(user, allocationUsd=9990)
    ok(user.patch(f"/api/subscriptions/{sub['id']}", json={"autoTopUp": {"usd": 50, "every": "week"}}))
    next_top_up(env)
    now = sub_of(user, sub["id"])
    assert now["allocationUsd"] == 9990 and now["autoTopUp"]["nextAt"] == "2026-12-14T12:00:00Z"
    note = ok(user.get("/api/inbox"))[0]
    assert (note["kind"], note["title"]) == ("top_up_skipped", "BTC dip buyer: auto top-up skipped")
    assert note["body"] == "$50.00 wasn't added. You have $10.00 of free cash. The next one is on schedule."


@pytest.mark.parametrize("pause", ["strategy", "everything"])
def test_a_top_up_is_skipped_while_paused(env: Env, user: TestClient, pause: str) -> None:
    sub = subscribe(user)
    path = f"/api/subscriptions/{sub['id']}"
    ok(user.patch(path, json={"autoTopUp": {"usd": 50, "every": "week"}}))
    ok(user.patch(path, json={"status": "paused"}) if pause == "strategy" else user.post("/api/me/pause"))
    next_top_up(env)
    now = sub_of(user, sub["id"])
    assert now["allocationUsd"] == 1000 and now["autoTopUp"]["nextAt"] == "2026-12-14T12:00:00Z"


def test_a_stopped_strategy_loses_its_top_up(env: Env, user: TestClient) -> None:
    sub = subscribe(user)
    ok(user.patch(f"/api/subscriptions/{sub['id']}", json={"autoTopUp": {"usd": 50, "every": "week"}}))
    ok(user.delete(f"/api/subscriptions/{sub['id']}"))
    before = free_cash(user)
    next_top_up(env)
    assert free_cash(user) == before
    with env.session() as s:
        assert s.get(AutoTopUp, sub["id"]) is None


# --- stock mixes ---

def patch(user: TestClient, run: dict[str, Any], **body: Any) -> Any:
    return user.patch(f"/api/stocks/subscriptions/{run['id']}", json=body)


def test_money_added_to_a_stock_mix_is_invested_at_its_next_check(env: Env, user: TestClient) -> None:
    env.alpaca.cash = Decimal("2500")
    run = bought(env, user)
    out = ok(patch(user, run, allocationUsd=1100))  # within its drift band: only the added flag makes it trade
    assert out["allocationUsd"] == 1100 and 99 < out["cashUsd"] < 101
    at(env, 1, 10)
    assert engine_round(env)["decisions"][0]["reason"].startswith("You added money: back to ")
    ok(user.post(f"/api/stocks/rebalances/{waiting(user)[-1]['id']}/approve"))
    jobs(env)
    assert run_of(user, run["id"])["cashUsd"] < 5
    at(env, 2, 10)
    assert engine_round(env)["decisions"][0]["reason"].startswith("Monthly rebalance")  # not "added" again


def test_a_stock_mix_gives_back_only_its_cash(env: Env, user: TestClient) -> None:
    env.alpaca.cash = Decimal("2500")
    run = bought(env, user)
    code, message = error(patch(user, run, allocationUsd=500))
    assert code == "not_enough_cash" and message.endswith("nothing is sold to free up more.")
    ok(patch(user, run, allocationUsd=1400))
    assert ok(patch(user, run, allocationUsd=1100))["allocationUsd"] == 1100
    assert error(patch(user, run, allocationUsd=99))[0] == "too_small"
    assert error(patch(user, run, allocationUsd=9000))[0] == "not_enough_cash"


def test_no_money_leaves_a_mix_while_a_rebalance_waits(env: Env, user: TestClient) -> None:
    run = started(user)
    at(env, 30, 10, month=11)
    engine_round(env)
    assert error(patch(user, run, allocationUsd=500))[0] == "rebalancing"


def test_moving_money_moves_a_mixs_highs(env: Env, user: TestClient) -> None:
    env.alpaca.cash = Decimal("2500")
    run = bought(env, user)
    with env.session() as s:
        row = s.get(StockSubscription, run["id"])
        assert row is not None
        row.peak_cents, row.state = 125_000, {**row.state, "peak": 1250.0}
        s.commit()
    ok(patch(user, run, allocationUsd=2000))
    with env.session() as s:
        row = s.get(StockSubscription, run["id"])
        assert row is not None and row.peak_cents == 250_000 and row.state["peak"] == pytest.approx(2500)


def test_auto_top_up_of_a_stock_mix(env: Env, user: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    env.alpaca.cash = Decimal("1070")
    run = started(user)
    out = ok(patch(user, run, autoTopUp={"usd": 50, "every": "week"}))
    assert out["autoTopUp"]["nextAt"] == "2026-12-07T12:00:00Z"
    real = env.alpaca.account

    def down(*_: Any) -> Any:
        raise BrokerError(503, "Alpaca can't be reached.")

    monkeypatch.setattr(env.alpaca, "account", down)
    next_top_up(env)
    assert user.get("/api/inbox").json() == []  # tried again, not skipped
    monkeypatch.setattr(env.alpaca, "account", real)
    env.advance(minutes=5)
    scheduler.run_job("auto_top_ups", env.clock.now())
    assert run_of(user, run["id"])["allocationUsd"] == 1050
    next_top_up(env)  # $20 left
    assert run_of(user, run["id"])["allocationUsd"] == 1050
    assert user.get("/api/inbox").json()[0]["kind"] == "top_up_skipped"


# --- stock rules ---

def patch_rule(user: TestClient, rule: dict[str, Any], **body: Any) -> Any:
    return user.patch(f"/api/stocks/rules/{rule['id']}", json=body)


def test_money_moves_into_and_out_of_a_stock_rule(env: Env, user: TestClient) -> None:
    env.alpaca.cash = Decimal("2500")
    rule = rule_started(user, env, DIP)
    out = ok(patch_rule(user, rule, allocationUsd=1500))
    assert (out["allocationUsd"], out["cashUsd"], out["valueUsd"]) == (1500, 1500, 1500)
    assert facts(env, rule["id"])["cash"] == 1500  # what its next buys are sized from
    assert ok(user.get("/api/activity"))[0]["detail"] == "Added $500.00."
    assert error(patch_rule(user, rule, allocationUsd=2600)) == (
        "not_enough_cash", "You have $1,000.00 of stock cash free.")
    out = ok(patch_rule(user, rule, allocationUsd=100))
    assert (out["allocationUsd"], out["cashUsd"]) == (100, 100)
    assert error(patch_rule(user, rule, allocationUsd=99)) == ("too_small", "Keep at least $100 in a stock rule.")
    assert ok(user.get("/api/stocks/account"))["freeCash"] == 2400


def test_a_rule_that_buys_a_set_amount_keeps_at_least_one_buy(env: Env, user: TestClient) -> None:
    env.alpaca.cash = Decimal("2500")
    rule = rule_started(user, env, {"template": "price_drop", "symbols": ["SPY"], "allocationUsd": 1000,
                                    "params": {"usd": 400, "stopLossPct": 10}})
    assert error(patch_rule(user, rule, allocationUsd=399)) == (
        "too_small", "Keep at least the amount of one buy in it.")
    assert ok(patch_rule(user, rule, allocationUsd=400))["cashUsd"] == 400


def test_a_rule_that_only_sells_has_no_money_to_move(env: Env, user: TestClient) -> None:
    rule = rule_started(user, env, TAKE)
    want = ("bad_change", "This rule only sells shares you hold, so it has no money of its own.")
    assert error(patch_rule(user, rule, allocationUsd=500)) == want
    assert error(patch_rule(user, rule, autoTopUp={"usd": 50, "every": "week"})) == want


def test_auto_top_up_of_a_stock_rule(env: Env, user: TestClient) -> None:
    env.alpaca.cash = Decimal("1070")
    rule = rule_started(user, env, DIP)
    assert rule["autoTopUp"] is None
    out = ok(patch_rule(user, rule, autoTopUp={"usd": 50, "every": "week"}))
    assert (out["autoTopUp"]["usd"], out["autoTopUp"]["every"]) == (50, "week")
    next_top_up(env)
    assert stock_rule_of(user, rule["id"])["allocationUsd"] == 1050
    next_top_up(env)  # only $20 left
    assert stock_rule_of(user, rule["id"])["allocationUsd"] == 1050
    assert ok(user.get("/api/inbox"))[0]["kind"] == "top_up_skipped"
