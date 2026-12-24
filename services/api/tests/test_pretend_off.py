"""Pretend money off (osprey_api/pretend.py; owner, 2026-12-23): the default on a server. Nothing pretend can be
started, what still ran is stopped once at the start, and real money works as before. No network."""

import dataclasses
from decimal import Decimal
from typing import Any
from urllib.parse import parse_qs, urlparse

import pytest
from conftest import QUIZ_EXPERIENCED, Env, take_quiz
from fastapi.testclient import TestClient
from sqlalchemy import select
from test_real_money_customers import ANN, ON, buy, connect_live, error, invite, live_of, ok

from osprey_api import pretend, stocks
from osprey_api.config import Settings, from_env, get_settings, set_settings
from osprey_api.models import InboxMessage, Rule, StockOrder, StockRecurringBuy, StockSubscription, Subscription, User
from osprey_api.trading import controls

RECURRING = {"symbol": "SPY", "usd": 10, "every": "day", "mode": "approve"}
RULE = {"template": "buy-the-dip", "coin": "BTC", "usd": 50, "mode": "approve"}


def turn(env: Env, on: bool) -> None:
    """A restart with PRETEND_MONEY set to `on`."""
    set_settings(dataclasses.replace(get_settings(), pretend_money=on))
    with env.session() as db:
        pretend.apply(db, env.clock.now())


@pytest.fixture
def ann(env: Env) -> TestClient:
    invite(ANN)
    c = env.privy_client(ANN)
    take_quiz(c, QUIZ_EXPERIENCED)
    return c


def test_it_is_off_unless_asked_for(monkeypatch: pytest.MonkeyPatch) -> None:
    assert Settings().pretend_money is False
    monkeypatch.delenv("PRETEND_MONEY", raising=False)
    assert from_env().pretend_money is False
    monkeypatch.setenv("PRETEND_MONEY", "1")
    assert from_env().pretend_money is True


def test_every_pretend_change_is_refused(env: Env, ann: TestClient) -> None:
    turn(env, False)
    calls: list[tuple[str, dict[str, Any]]] = [
        ("/api/trades", {"coin": "BTC", "side": "buy", "usd": 50}), ("/api/account/reset", {}),
        ("/api/subscriptions", {}), ("/api/rules", RULE), ("/api/recurring", {}),
        ("/api/approvals/x/approve", {})]
    for path, body in calls:
        assert error(ann.post(path, json=body)) == (403, "pretend_money_off"), path
    for path in ("link", "deposit", "withdraw", "card"):
        assert error(ann.post(f"/api/bank/{path}", json={"usd": 50})) == (403, "no_bank_here"), path


def test_stocks_never_fall_back_to_a_paper_account(env: Env, ann: TestClient) -> None:
    turn(env, False)
    orders = len(env.alpaca.orders)
    needed = (403, "real_money_needed")
    assert error(ann.get("/api/stocks/account")) == needed
    assert error(buy(ann, 10)) == needed
    assert error(ann.post("/api/stocks/recurring", json=RECURRING)) == needed
    assert ann.get("/api/stocks/search").status_code == 200  # prices still show
    assert len(env.alpaca.orders) == orders

    connect_live(env, ann)
    ok(ann.post("/api/stocks/real-money", json=ON))
    assert ok(ann.get("/api/stocks/account"))["owner"] == "real"
    assert ok(buy(ann, 10, realMoney=True))["owner"] == "real"
    assert len(live_of(env, "ann").orders) == 1 and len(env.alpaca.orders) == orders

    ok(ann.post("/api/stocks/real-money", json={"on": False}))
    assert error(buy(ann, 10)) == needed


def test_what_still_ran_is_stopped_once_and_the_old_history_is_hidden(env: Env, ann: TestClient) -> None:
    ok(ann.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 50}))
    ok(ann.post("/api/stocks/recurring", json=RECURRING))
    connect_live(env, ann)
    ok(ann.post("/api/stocks/real-money", json=ON))
    real = ok(ann.post("/api/stocks/recurring", json=RECURRING | {"realMoney": True}))
    env.advance(minutes=1)
    turn(env, False)

    with env.session() as db:
        by_id = {r.id: r.status for r in db.scalars(select(StockRecurringBuy))}
        assert by_id.pop(real["id"]) == "active"  # real money keeps running
        assert list(by_id.values()) == ["deleted"]
        for table in (Subscription, StockSubscription):
            assert all(r.status == "stopped" for r in db.scalars(select(table)))  # type: ignore[attr-defined]
        assert all(r.status == "deleted" for r in db.scalars(select(Rule)))
    shown = {e["title"] for e in ann.get("/api/activity").json()}  # from before: what was real money, nothing else
    assert shown == {"Connected your real-money Alpaca account", "Turned on real money for stocks",
                     "Recurring buy set up: $10.00 of SPY every trading day"}
    assert ann.get("/api/inbox").json() == []

    env.advance(minutes=1)
    ok(buy(ann, 10, realMoney=True))
    before = ann.get("/api/activity").json()
    assert before
    env.advance(minutes=1)
    turn(env, False)  # another restart changes nothing
    assert ann.get("/api/activity").json() == before


def test_real_money_history_from_before_stays(env: Env, ann: TestClient) -> None:
    connect_live(env, ann)
    ok(buy(ann, 10))  # paper
    ok(ann.post("/api/stocks/real-money", json=ON))
    live = live_of(env, "ann")
    env.alpaca.is_open = live.is_open = False
    env.advance(minutes=1)
    ok(buy(ann, 20, realMoney=True))  # waits for the open, so its fill is also an inbox message
    live.fill_all()
    env.advance(minutes=1)
    with env.session() as db:
        db.add(InboxMessage(user_key="privy:" + ANN, at=env.clock.now(), kind="blocked", title="Real money: check it"))
        stocks.sync_orders(db, env.clock.now())
        db.commit()
    env.advance(minutes=1)
    turn(env, False)
    activity = [(e["kind"], e["title"], e["amountUsd"]) for e in ann.get("/api/activity").json()]
    assert [a for a in activity if a[0].startswith("stock_")] == [
        ("stock_buy", "Bought $20.00 of SPY", 20.0), next(a for a in activity if a[0] == "stock_order")]
    assert not any("$10" in t for _, t, _ in activity)
    assert {m["title"] for m in ann.get("/api/inbox").json()} == {"Bought $20.00 of SPY", "Real money: check it"}


def test_open_paper_orders_are_no_longer_followed_and_never_hold_up_real_ones(env: Env, ann: TestClient) -> None:
    """Their Alpaca connection moves to the paper account, so nothing could ever finish them (sync_orders)."""
    url = ok(ann.post("/api/brokers/alpaca/connect"))["url"]
    env.client.get("/api/brokers/alpaca/callback",
                   params={"state": parse_qs(urlparse(url).query)["state"][0], "code": "ann-paper"})
    connect_live(env, ann)
    paper, live = env.oauth.accounts["token-ann-paper"], live_of(env, "ann")
    env.alpaca.is_open = paper.is_open = live.is_open = False  # orders wait for the open
    ok(buy(ann, 10))
    ok(ann.post("/api/stocks/real-money", json=ON))
    ok(buy(ann, 20, realMoney=True))
    env.advance(minutes=1)
    turn(env, False)
    p = env.privy_client(ANN)
    p.headers["X-Osprey-Book"] = "paper"
    assert ok(p.get("/api/stocks/account"))["owner"] == "own"
    with env.session() as db:
        assert {o.owner: o.status for o in db.scalars(select(StockOrder))} == {"own": "canceled", "real": "accepted"}
        for account in (paper, live):
            account.fill_all()
        stocks.sync_orders(db, env.clock.now())
        assert {o.owner: o.status for o in db.scalars(select(StockOrder))} == {"own": "canceled", "real": "filled"}
    assert not any("$10" in e["title"] for e in ann.get("/api/activity").json())


def test_a_loss_limit_never_reads_the_old_pretend_account(env: Env, ann: TestClient) -> None:
    ok(ann.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 9000}))
    ok(ann.put("/api/me/limits", json={"dailyLossLimitPct": 1}))
    env.feed.prices["BTC"] = Decimal("1")
    env.advance(minutes=5)
    turn(env, False)
    with env.session() as db:
        controls.check_loss_limits(db, env.clock.now())
        assert db.get(User, "privy:" + ANN).paused is False  # type: ignore[union-attr]
    turn(env, True)
    with env.session() as db:
        controls.check_loss_limits(db, env.clock.now())
        assert db.get(User, "privy:" + ANN).paused is True  # type: ignore[union-attr]
