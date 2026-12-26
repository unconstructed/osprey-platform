"""Real-money stock orders at a customer's own broker through SnapTrade (osprey_api/snapbroker.py): the account they
pick, the switch and the caps, and an order whose answer is lost. SnapTrade's API is faked at the HTTP level."""

import json
from collections.abc import Iterator
from datetime import datetime
from decimal import Decimal
from typing import Any

import httpx
import pytest
from conftest import Env, take_quiz
from fastapi.testclient import TestClient
from sqlalchemy import select
from test_broker_links import ANN, KEY, FakeSnap
from test_real_money import OWNER_DID, OWNER_KEY, QUIZ_EXPERIENCED, change, error, ok, status, turn_on
from test_real_money import order as any_order

from osprey_api import brokerlinks, stocks
from osprey_api.models import StockHome, StockOrder
from osprey_api.snaptrade import SnapTrade


class Trader(FakeSnap):
    """SnapTrade with a broker that takes stock orders and fills them at once at $600 a share."""

    def __init__(self, env: Env) -> None:
        super().__init__()
        self.now = env.clock.now
        self.cash, self.held = Decimal(1000), Decimal(0)
        self.orders: list[dict[str, Any]] = []
        self.sent: list[dict[str, Any]] = []
        self.fill, self.lose, self.refuse = True, False, ""
        self.read_at: datetime | None = None  # set: SnapTrade's copy of the holdings is from then, and doesn't move
        self.old = Decimal(0)

    def add(self, i: str, side: str, qty: Decimal, status: str, at: datetime) -> dict[str, Any]:
        o = {"brokerage_order_id": i, "status": status, "order_type": {"kind": "market"}, "time_in_force": "DAY",
             "legs": [{"action": side, "instrument": {"kind": "etf", "raw_symbol": "SPY"}}],
             "total_quantity": str(qty), "filled_quantity": str(qty) if status == "EXECUTED" else "0",
             "execution_price": "600" if status == "EXECUTED" else None, "time_placed": at.isoformat(),
             "time_updated": at.isoformat()}
        self.orders.append(o)
        return o

    def __call__(self, req: httpx.Request) -> httpx.Response:
        path, as_of = req.url.path, (self.read_at or self.now()).isoformat()
        fresh = {"data_freshness": {"as_of": as_of}}
        if path == "/trade/place":
            super().__call__(httpx.Request("GET", req.url.copy_with(path="/authorizations"), headers={
                "Signature": brokerlinks_signature(req, "/authorizations")}))  # the user is known
            body = json.loads(req.content)
            self.sent.append(body)
            if self.refuse:
                return httpx.Response(400, json={"detail": self.refuse})
            qty = Decimal(body["notional_value"]) / 600 if "notional_value" in body else Decimal(str(body["units"]))
            o = self.add(f"b-{len(self.orders)}", body["action"], qty, "EXECUTED" if self.fill else "PENDING",
                         self.now())
            if self.fill:
                sign = 1 if body["action"] == "BUY" else -1
                self.held += sign * qty
                self.cash -= sign * qty * 600
            if self.lose:
                raise httpx.ReadTimeout("lost")
            return httpx.Response(200, json=o | {"order_type": "Market", "action": body["action"]})
        if "/orders/" in path:
            which = path.split("/orders/")[1]
            if which in ("recent", "all"):
                return httpx.Response(200, json={"results": self.orders, **fresh})
            found = [o for o in self.orders if o["brokerage_order_id"] == which]
            return httpx.Response(200, json=found[0]) if found else httpx.Response(404, json={})
        if path.endswith("/balances/v2"):
            return httpx.Response(200, json={"cash": [{"currency": "USD", "amount": str(self.cash)}], **fresh})
        if path.endswith("/positions/all"):
            units = self.old if self.read_at else self.held
            return httpx.Response(200, json={"results": [
                {"instrument": {"kind": "etf", "raw_symbol": "SPY"}, "units": str(units), "price": "600",
                 "cost_basis": "600"},
                {"instrument": {"kind": "crypto", "raw_symbol": "BTC"}, "units": "1", "price": "50000"}], **fresh})
        return super().__call__(req)


def brokerlinks_signature(req: httpx.Request, path: str) -> str:
    from osprey_api.snaptrade import signature

    return signature(KEY, path, req.url.query.decode(), None)


@pytest.fixture
def snap(env: Env) -> Iterator[Trader]:
    fake = Trader(env)
    brokerlinks.set_snaptrade(SnapTrade("client-1", KEY, httpx.Client(transport=httpx.MockTransport(fake))))
    change(real_money_privy_did=OWNER_DID, real_money_max_trade_usd=100.0, real_money_max_total_usd=500.0)
    yield fake
    brokerlinks.set_snaptrade(None)


@pytest.fixture
def owner(env: Env, snap: Trader) -> TestClient:
    """The owner with no Alpaca live key, and Coinbase connected but not picked yet."""
    c = TestClient(env.app, base_url="http://localhost:8000",
                   headers={"Authorization": f"Bearer {env.privy.token(OWNER_DID)}"})
    take_quiz(c, QUIZ_EXPERIENCED)
    ok(c.post("/api/brokers/linked/connect", json={"broker": "COINBASE"}))
    snap.link()
    c.get("/api/brokers/linked")
    return c


def order(c: TestClient, usd: float, side: str = "buy") -> httpx.Response:
    return any_order(c, "SPY", usd, side, realMoney=True)


def pick(c: TestClient, on: bool = True, account: str = "acc-link-1") -> httpx.Response:
    return c.post("/api/brokers/linked/link-1/stocks", json={"account": account, "on": on})


def latest(env: Env) -> StockOrder:
    with env.session() as db:
        return db.scalars(select(StockOrder).order_by(StockOrder.at.desc())).first()  # type: ignore[return-value]


def follow(env: Env) -> None:
    with env.session() as db:
        stocks.sync_orders(db, env.clock.now())


def test_buy_and_sell_at_the_broker_they_picked(env: Env, owner: TestClient, snap: Trader) -> None:
    assert status(owner)["account"] is False
    assert owner.post("/api/stocks/real-money", json={"on": True, "confirm": "REAL MONEY"}).status_code == 409
    ok(pick(owner))
    link = owner.get("/api/brokers/linked").json()["links"][0]
    assert (link["canTradeStocks"], link["accounts"][0]["tradesStocks"]) == (True, True)
    assert snap.sent == [] and status(owner)["on"] is False  # picking it turns nothing on
    turn_on(owner)

    ok(order(owner, usd=60))
    assert snap.sent == [{"account_id": "acc-link-1", "action": "BUY", "symbol": "SPY", "order_type": "Market",
                          "time_in_force": "Day", "trading_session": "REGULAR", "notional_value": "60.00"}]
    o = latest(env)
    assert (o.owner, o.broker, o.status, o.filled_qty) == ("real", "Coinbase", "filled", Decimal("0.1"))
    account = owner.get("/api/stocks/account").json()
    assert (account["broker"], account["cash"]) == ("Coinbase", 940.0)
    assert [(p["symbol"], p["qty"]) for p in account["positions"]] == [("SPY", 0.1)]  # Bitcoin isn't a stock
    assert "in your real-money account at Coinbase" in owner.get("/api/activity").json()[0]["detail"]

    ok(order(owner, usd=30, side="sell"))
    assert snap.sent[-1]["units"] == 0.05 and snap.sent[-1]["action"] == "SELL"
    assert env.alpaca.placed == []


def test_the_caps_count_what_the_broker_has(env: Env, owner: TestClient, snap: Trader) -> None:
    ok(pick(owner))
    turn_on(owner)
    assert error(order(owner, usd=101))[0] == "real_money_cap"
    snap.add("theirs", "BUY", Decimal("0.7"), "PENDING", env.clock.now())  # $420, placed at Coinbase itself
    assert status(owner)["usedUsd"] == 420.0
    assert error(order(owner, usd=90))[0] == "real_money_cap"
    assert snap.sent == []
    snap.orders.clear()

    snap.read_at = env.clock.now()  # SnapTrade's holdings stop moving: what filled since still counts
    env.advance(minutes=1)
    for _ in range(5):
        ok(order(owner, usd=90))
        env.advance(minutes=1)
    assert status(owner)["usedUsd"] == 450.0
    assert error(order(owner, usd=90))[0] == "real_money_cap"
    assert owner.get("/api/stocks/account").json()["cash"] == 100.0  # 550 left, less the 450 not seen yet


def test_a_lost_answer_is_found_again_and_never_sent_twice(env: Env, owner: TestClient, snap: Trader) -> None:
    ok(pick(owner))
    turn_on(owner)
    snap.lose = True
    assert error(order(owner, usd=60))[0] == "real_money_unsure"
    assert latest(env).status == "unknown"
    follow(env)
    assert latest(env).status == "filled" and len(snap.sent) == 1

    env.advance(minutes=2)
    assert error(order(owner, usd=60))[0] == "real_money_unsure"
    snap.add("twin", "BUY", Decimal("0.1"), "EXECUTED", env.clock.now())  # which one is ours can't be told
    env.advance(minutes=6)
    follow(env)
    assert latest(env).status == "unknown"

    snap.orders = snap.orders[:1]  # it never got there, and a far bigger one placed at Coinbase then isn't ours
    snap.add("big", "BUY", Decimal(10), "EXECUTED", latest(env).at)
    follow(env)
    assert latest(env).status == "failed" and len(snap.sent) == 2


def test_an_order_waits_and_a_refusal_says_why(env: Env, owner: TestClient, snap: Trader) -> None:
    ok(pick(owner))
    turn_on(owner)
    snap.fill = False
    ok(order(owner, usd=60))
    assert latest(env).status == "accepted"
    snap.orders[0] |= {"status": "EXECUTED"}  # how much and at what price come a moment later
    follow(env)
    assert latest(env).status == "accepted" and status(owner)["usedUsd"] >= 60
    snap.orders[0] |= {"filled_quantity": "0.1", "execution_price": "600"}
    follow(env)
    assert latest(env).status == "filled"

    env.advance(minutes=1)
    snap.refuse = "Fractional orders are not supported."
    code, said = error(order(owner, usd=60))
    assert code == "broker_said_no"
    assert said == "Coinbase didn't take this order. It said: Fractional orders are not supported."
    snap.refuse = f"bad {next(iter(snap.users.values()))}"  # never repeats a secret
    assert "gave no reason" in error(order(owner, usd=60))[1]


def test_leaving_the_broker_turns_real_money_off(env: Env, owner: TestClient, snap: Trader) -> None:
    for leave in (lambda: pick(owner, on=False), lambda: owner.delete("/api/brokers/linked/link-1")):
        ok(pick(owner))
        turn_on(owner)
        ok(leave())
        s = status(owner)
        assert (s["on"], s["account"]) == (False, False)
        assert error(order(owner, 50))[0] == "real_money_changed" and snap.sent == []
    with env.session() as db:
        assert db.get(StockHome, OWNER_KEY) is None


def test_a_link_gone_at_the_broker_never_falls_back(env: Env, owner: TestClient, snap: Trader) -> None:
    ok(pick(owner))
    turn_on(owner)
    snap.links[next(iter(snap.users))] = []
    owner.get("/api/brokers/linked")
    assert (status(owner)["on"], status(owner)["account"]) == (False, False)


def test_who_may_pick_which(env: Env, owner: TestClient, snap: Trader) -> None:
    ann = env.privy_client(ANN)
    assert pick(ann).status_code == 404  # not open to customers
    change(snaptrade_for="all")
    assert pick(ann).status_code == 404  # not theirs
    ok(ann.post("/api/brokers/linked/connect", json={"broker": "ETRADE"}))
    snap.link("ETRADE", n=2)
    assert ann.get("/api/brokers/linked").json()["links"][0]["canTradeStocks"] is False
    r = ann.post("/api/brokers/linked/link-2/stocks", json={"account": "acc-link-2", "on": True})
    assert error(r)[0] == "broker_cant_trade"  # no stock order was tried there yet
    assert pick(owner, account="old").status_code == 404  # closed
    snap.links[next(iter(snap.users))][0]["type"] = "read"
    assert error(pick(owner))[0] == "broker_cant_trade"
    assert snap.sent == []
