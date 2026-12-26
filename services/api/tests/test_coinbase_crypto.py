"""Real-money crypto in a person's own connected Coinbase (osprey_api/coinbase/): the book of its own, the switch and
the caps, orders sent and booked, an answer that is lost, the account against the books, and each automatic path.
SnapTrade's API is faked at the HTTP level. No network, no real order."""

import json
import uuid
from collections.abc import Iterator
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Any

import httpx
import pytest
from conftest import ADMIN_TOKEN, ENGINE_TOKEN, Env, save_fixture
from fastapi.testclient import TestClient
from sqlalchemy import select
from test_broker_links import ANN, KEY, FakeSnap
from test_real_money import OWNER_DID, change
from test_trading_subscriptions import add_bars, engine_decides

from osprey_api import accounts, brokerlinks, scheduler
from osprey_api.models import CoinbaseBook, Fill, RealSwap, SnapTradeOrder, User
from osprey_api.prices import Candle
from osprey_api.snaptrade import SnapTrade, signature

BOOK_KEY = f"coinbase:{OWNER_DID}"
ON = {"on": True, "confirm": "REAL MONEY"}
FEE = Decimal("0.009")


class Coinbase(FakeSnap):
    """SnapTrade with a Coinbase that takes crypto orders and fills them at once at the feed's price. SnapTrade lags:
    orders and money are as the real one lists them."""

    def __init__(self, env: Env) -> None:
        super().__init__()
        self.env = env
        self.usd, self.usdc = Decimal(0), Decimal(500)
        self.coins: dict[str, Decimal] = {}
        self.orders: list[dict[str, Any]] = []
        self.sent: list[dict[str, Any]] = []
        self.lose = self.never_got_there = self.hang = False
        self.refuse = ""
        self.worse = Decimal(0)  # its quote against the feed's price, as a part of it
        self.charged = FEE  # what it really takes
        self.previewed = FEE
        self.stale: tuple[datetime, Decimal, dict[str, Decimal]] | None = None  # SnapTrade's old copy

    def signed(self, req: httpx.Request, body: Any) -> None:
        query = dict(req.url.params)
        assert query["userSecret"] == self.users[query["userId"]]
        assert req.headers["Signature"] == signature(KEY, req.url.path, req.url.query.decode(), body)

    def fill(self, body: dict[str, Any]) -> dict[str, Any]:
        coin, cash = body["instrument"]["symbol"].split("-")
        units, price = Decimal(body["amount"]), self.env.feed.prices[coin]
        sign = 1 if body["side"] == "BUY" else -1
        at = self.env.clock.now().isoformat()
        o = {"brokerage_order_id": f"cb-{len(self.orders)}", "status": "PENDING" if self.hang else "EXECUTED",
             "legs": [{"action": body["side"], "instrument": {"kind": "crypto", "raw_symbol": coin}}],
             "order_type": {"kind": "market"}, "time_in_force": "IOC", "total_quantity": str(units),
             "filled_quantity": "0" if self.hang else str(units), "execution_price": None if self.hang else str(price),
             "time_placed": at, "time_updated": at}
        self.orders.append(o)
        if not self.hang:
            self.coins[coin] = self.coins.get(coin, Decimal(0)) + sign * units
            moved = -sign * units * price - units * price * self.charged
            if cash == "USD":
                self.usd += moved
            else:
                self.usdc += moved
            assert self.usd >= 0 and self.usdc >= 0 and self.coins[coin] >= 0
        return o

    def __call__(self, req: httpx.Request) -> httpx.Response:
        path = req.url.path
        body: dict[str, Any] = json.loads(req.content) if req.content else {}
        as_of, usdc, coins = self.stale or (self.env.clock.now(), self.usdc, self.coins)
        fresh = {"data_freshness": {"as_of": as_of.isoformat()}}
        if self.down or not path.startswith("/accounts/"):
            return super().__call__(req)
        self.signed(req, body or None)
        if path.endswith("/trading/crypto/preview"):
            coin = body["instrument"]["symbol"].split("-")[0]
            return httpx.Response(200, json={"estimated_fee": {
                "currency": "USD", "amount": str(Decimal(body["amount"]) * self.env.feed.prices[coin]
                                              * self.previewed)}})
        if path.endswith("/trading/crypto"):
            self.sent.append(body)
            if self.refuse:
                return httpx.Response(400, json={"detail": self.refuse})
            if self.never_got_there:
                raise httpx.ReadTimeout("lost")
            o = self.fill(body)
            if self.lose:
                raise httpx.ReadTimeout("lost")
            return httpx.Response(200, json={"brokerage_order_id": o["brokerage_order_id"], "order": o})
        if path.endswith("/cryptocurrencyPairs"):
            return httpx.Response(200, json={"items": [{"symbol": "BTC-USDC", "base": "BTC", "quote": "USDC"}]})
        if path.endswith("/quote"):
            p = self.env.feed.prices[path.split("/")[-2].split("-")[0]]
            return httpx.Response(200, json={"bid": str(p * (1 - self.worse)), "ask": str(p * (1 + self.worse))})
        if "/orders/" in path:
            which = path.split("/orders/")[1]
            if which in ("recent", "all"):
                return httpx.Response(200, json={"results": self.orders, **fresh})
            return httpx.Response(200, json=next(o for o in self.orders if o["brokerage_order_id"] == which))
        if path.endswith("/balances/v2"):
            return httpx.Response(200, json={"cash": [{"currency": "USD", "amount": str(self.usd)}], **fresh})
        assert path.endswith("/positions/all")
        held = {"USDC": usdc, **coins}
        return httpx.Response(200, json={"results": [
            {"instrument": {"kind": "crypto", "raw_symbol": c}, "units": str(q), "price": "1"}
            for c, q in held.items() if q] + [
            {"instrument": {"kind": "stock", "raw_symbol": "F"}, "units": "2", "price": "11"}], **fresh})


class World:
    def __init__(self, env: Env, snap: Coinbase, did: str = OWNER_DID) -> None:
        self.env, self.snap = env, snap
        self.own = self.client(env, did)
        self.c = self.client(env, did, "coinbase")
        ok(self.own.post("/api/brokers/linked/connect", json={"broker": "COINBASE"}))
        snap.link()
        ok(self.own.get("/api/brokers/linked"))

    @staticmethod
    def client(env: Env, did: str, book: str = "") -> TestClient:
        return TestClient(env.app, base_url="http://localhost:8000", headers={
            "Authorization": f"Bearer {env.privy.token(did)}"} | ({"X-Osprey-Book": book} if book else {}))

    def on(self) -> None:
        ok(self.c.post("/api/real-money/crypto", json=ON))
        self.tick()  # the first check: what the account holds comes in

    def tick(self, **later: float) -> None:
        if later:
            self.env.advance(**later)
        scheduler.run_job("coinbase", self.env.clock.now())

    def trade(self, usd: float, side: str = "buy", coin: str = "BTC", key: str = "", **more: Any) -> httpx.Response:
        return self.c.post("/api/trades", json={"coin": coin, "side": side, "usd": usd,
                                                "idempotencyKey": key or str(uuid.uuid4()), **more})

    def status(self) -> dict[str, Any]:
        out: dict[str, Any] = ok(self.c.get("/api/real-money"))["crypto"]
        return out

    def free(self) -> dict[str, Any]:
        out: dict[str, Any] = ok(self.c.get("/api/account"))["free"]
        return out

    def swaps(self) -> list[RealSwap]:
        with self.env.session() as s:
            return list(s.scalars(select(RealSwap).order_by(RealSwap.queue_no)))

    def last(self) -> tuple[str, str | None]:
        w = self.swaps()[-1]
        return w.status, w.code

    def inbox(self) -> list[str]:
        return [m["title"] for m in ok(self.c.get("/api/inbox"))]


def ok(r: Any) -> Any:
    assert r.status_code == 200, r.text
    return r.json()


def error(r: Any) -> tuple[int, str]:
    assert r.status_code != 200, r.text
    return r.status_code, r.json()["error"]["code"]


@pytest.fixture
def snap(env: Env) -> Iterator[Coinbase]:
    fake = Coinbase(env)
    brokerlinks.set_snaptrade(SnapTrade("client-1", KEY, httpx.Client(transport=httpx.MockTransport(fake))))
    change(real_money_privy_did=OWNER_DID)
    yield fake
    brokerlinks.set_snaptrade(None)


@pytest.fixture
def w(env: Env, snap: Coinbase) -> World:
    return World(env, snap)


# --- who, and the switch ---

def test_only_the_owner_and_only_through_the_port_forward(env: Env, snap: Coinbase) -> None:
    change(snaptrade_for="all", real_money_crypto_invited_dids="all")  # customers have their brokers and Base wallets
    ann = World.client(env, ANN, "coinbase")
    assert error(ann.get("/api/me"))[0] == 403
    outside = env.privy_client(OWNER_DID)
    outside.headers["X-Osprey-Book"] = "coinbase"
    change(real_money_crypto_invited_dids="")
    assert error(outside.get("/api/me"))[0] == 403
    device = env.device_client()
    device.headers["X-Osprey-Book"] = "coinbase"
    assert error(device.get("/api/me"))[0] == 403


def test_the_app_shows_it_once_coinbase_is_connected(env: Env, snap: Coinbase) -> None:
    before = World.client(env, OWNER_DID)
    assert ok(before.get("/api/me"))["realMoney"]["coinbase"] is False
    w = World(env, snap)
    assert ok(w.own.get("/api/me"))["realMoney"]["coinbase"] is True
    me = ok(w.c.get("/api/me"))
    assert (me["userKey"], me["kind"]) == (BOOK_KEY, "coinbase")
    assert error(w.c.get("/api/stocks/account"))[1] == "not_on_real_money"
    assert error(w.c.get("/api/brokers/linked"))[1] == "not_on_real_money"


def test_turning_it_on_needs_the_words_and_a_connection_that_trades(w: World, snap: Coinbase) -> None:
    assert error(w.trade(20))[1] == "real_money_off"
    assert error(w.c.post("/api/real-money/crypto", json={"on": True}))[1] == "real_money_confirm"
    link = next(iter(snap.links.values()))[0]
    link["type"] = "read"
    assert error(w.c.post("/api/real-money/crypto", json=ON)) == (409, "coinbase_not_ready")
    link["type"] = "trade"
    assert ok(w.own.get("/api/me"))["realMoney"]["started"] is False
    w.on()
    assert ok(w.own.get("/api/me"))["realMoney"]["started"] is True  # the app opens on real money
    s = w.status()
    assert (s["venue"], s["on"], s["ready"], s["matchesBooks"]) == ("coinbase", True, True, True)
    assert w.free()["cash"] == 500.0 and snap.sent == []
    assert "SOL" in [c["coin"] for c in s["coins"]]  # more than the wallet on Base trades by default
    save_fixture("coinbase-money", ok(w.c.get("/api/real-money")))


def test_off_by_the_person_the_admin_or_a_disconnect_cancels_what_waits(w: World, env: Env, snap: Coinbase) -> None:
    w.on()
    ok(w.trade(20))
    ok(w.c.post("/api/real-money/crypto", json={"on": False}))
    assert w.last() == ("cancelled", "real_money_off") and snap.sent == []
    w.on()
    ok(env.client.post("/api/admin/real-money/crypto/off", headers={"Authorization": f"Bearer {ADMIN_TOKEN}"}))
    assert w.status()["on"] is False
    w.on()
    ok(w.trade(20))
    assert w.own.delete("/api/brokers/linked/link-1").status_code == 200
    assert w.last() == ("cancelled", "real_money_off")
    s = w.status()
    assert (s["on"], s["ready"], s["reasons"][0]["code"]) == (False, False, "not_connected")
    w.tick(minutes=6)
    assert snap.sent == []


# --- a hand trade ---

def test_buy_and_sell_by_hand(w: World, snap: Coinbase) -> None:
    w.on()
    assert error(w.c.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 20}))[1] == "no_idempotency_key"
    key = str(uuid.uuid4())
    got = ok(w.trade(100, key=key))
    assert (got["status"], got["swap"]["status"]) == ("sending", "queued") and w.free()["qty"] == {}
    w.tick()
    ok(w.trade(100, key=key))  # the app's retry
    w.tick()
    [sent] = snap.sent
    units = Decimal(sent["amount"])
    assert sent == {"instrument": {"symbol": "BTC-USDC", "type": "CRYPTOCURRENCY_PAIR"}, "side": "BUY",
                    "type": "MARKET", "time_in_force": "IOC", "amount": "0.00197628"}
    free = w.free()
    assert free["qty"] == {"BTC": float(units)} and 400 <= free["cash"] <= 401  # never more than asked, with the fee
    assert w.last() == ("confirmed", None)
    entry = next(e for e in ok(w.c.get("/api/activity")) if e["title"].startswith("Bought"))
    assert "Coinbase's fees. In your Coinbase." in entry["detail"] and "Base" not in entry["detail"]
    w.tick(minutes=6)
    assert w.status()["matchesBooks"] is True

    ok(w.trade(50, "sell"))
    w.tick()
    assert (snap.sent[-1]["side"], snap.sent[-1]["amount"]) == ("SELL", "0.001")
    ok(w.trade(40, "sell", all=True))
    w.tick()
    assert w.free()["qty"] == {} and snap.coins["BTC"] == 0
    csv = w.c.get("/api/tax-export.csv").text
    assert csv.startswith("# Real money in your own Coinbase")


def test_a_buy_with_a_high_fee_still_costs_no_more_than_asked(w: World, snap: Coinbase) -> None:
    w.on()
    snap.charged = snap.previewed = Decimal("0.03")
    ok(w.trade(100))
    w.tick()
    assert w.last() == ("confirmed", None)
    assert 400 <= snap.usdc <= 401 and 400 <= w.free()["cash"] <= 401


def test_a_big_sell_goes_out_in_legs_under_the_cap(w: World, snap: Coinbase) -> None:
    snap.coins["ETH"] = Decimal("0.12")  # $240, bought before Osprey
    w.on()
    assert w.free()["qty"] == {"ETH": 0.12}
    ok(w.trade(240, "sell", coin="ETH", all=True))
    for _ in range(3):
        w.tick(seconds=5)
    assert [s["amount"] for s in snap.sent] == ["0.05", "0.05", "0.02"]
    assert w.last() == ("confirmed", None) and w.free()["qty"] == {}


def test_the_coins_step_is_kept(w: World, env: Env, snap: Coinbase) -> None:
    w.on()
    env.prices._steps["BTC"] = Decimal("0.0001")
    ok(w.trade(100))
    w.tick()
    assert snap.sent[0]["amount"] == "0.0019"


def test_the_caps(w: World, snap: Coinbase) -> None:
    change(real_money_crypto_max_trade_usd=100.0, real_money_crypto_max_total_usd=150.0)
    w.on()
    assert error(w.trade(101))[1] == "real_trade_cap"
    ok(w.trade(100))
    w.tick()
    assert error(w.trade(60))[1] == "real_total_cap"
    assert len(snap.sent) == 1


def test_dollars_or_usdc_whichever_is_more_and_never_more_than_is_there(w: World, snap: Coinbase) -> None:
    snap.usd, snap.usdc = Decimal(60), Decimal(40)
    w.on()
    assert w.free()["cash"] == 100.0
    ok(w.trade(80))
    w.tick()
    assert w.last() == ("failed", "no_cash") and snap.sent == []
    ok(w.trade(50))
    w.tick()
    assert snap.sent[0]["instrument"]["symbol"] == "BTC-USD"


def test_a_bad_price_a_refusal_and_a_dry_run_trade_nothing(w: World, snap: Coinbase) -> None:
    w.on()
    snap.worse = Decimal("0.05")
    ok(w.trade(50))
    w.tick()
    assert w.last() == ("failed", "price_gap")
    snap.worse, snap.refuse = Decimal(0), "Insufficient balance"
    ok(w.trade(50))
    w.tick()
    assert w.last() == ("failed", "order_refused") and len(snap.sent) == 1
    change(real_money_crypto_dry_run=True)
    snap.refuse = ""
    ok(w.trade(50))
    w.tick()
    assert w.last() == ("dry_run", "dry_run") and len(snap.sent) == 1 and w.free()["cash"] == 500.0


def test_an_unreachable_coinbase_is_waited_for_then_given_up(w: World, snap: Coinbase) -> None:
    w.on()
    ok(w.trade(50))
    snap.down = True
    w.tick()
    assert w.last() == ("queued", "exchange_offline")
    w.tick(hours=1)
    assert w.last() == ("expired", "exchange_offline") and snap.sent == []


# --- an order whose answer is lost ---

def test_a_lost_answer_is_found_and_never_sent_again(w: World, snap: Coinbase) -> None:
    w.on()
    snap.orders.append({"brokerage_order_id": "theirs", "status": "EXECUTED", "legs": [
        {"action": "BUY", "instrument": {"kind": "crypto", "raw_symbol": "BTC"}}], "total_quantity": "0.5",
        "filled_quantity": "0.5", "execution_price": "50000", "time_placed": w.env.clock.now().isoformat()})
    snap.lose = True
    ok(w.trade(100))
    w.tick()
    assert w.last() == ("working", None)
    w.tick(seconds=5)
    assert w.last() == ("confirmed", None) and len(snap.sent) == 1
    with w.env.session() as s:
        assert s.scalars(select(SnapTradeOrder.brokerage_order_id)).all() == ["cb-1"]


def test_one_never_found_pauses_automatic_trading_and_is_not_sent_again(w: World, snap: Coinbase) -> None:
    w.on()
    snap.never_got_there = True
    ok(w.trade(100))
    w.tick()
    w.tick(minutes=2)
    assert w.last()[0] == "working"
    w.tick(minutes=2)
    assert w.last() == ("failed", "order_lost") and len(snap.sent) == 1
    assert "Look at an order in Coinbase" in w.inbox()
    assert ok(w.own.get("/api/real-money"))["realBook"]["unread"] >= 1  # the app's dot while Stocks shows
    with w.env.session() as s:
        assert s.get_one(User, BOOK_KEY).paused
    w.tick(minutes=6)
    assert w.free()["cash"] == 500.0


def test_an_order_that_hangs_holds_the_next_one(w: World, snap: Coinbase) -> None:
    w.on()
    snap.hang = True
    ok(w.trade(50))
    ok(w.trade(60))
    w.tick()
    w.tick(seconds=5)
    assert len(snap.sent) == 1
    snap.orders[0]["status"] = "CANCELED"  # nothing filled
    w.tick(seconds=5)
    assert w.swaps()[0].status == "failed" and w.free()["cash"] == 500.0


# --- the account against the books ---

def test_fees_other_than_booked_are_put_right(w: World, snap: Coinbase) -> None:
    w.on()
    snap.charged = Decimal("0.006")
    w.env.advance(minutes=1)
    ok(w.trade(100))
    w.tick()
    w.tick(minutes=6)
    assert w.free()["cash"] == float(int(snap.usdc * 100)) / 100
    titles = [e["title"] for e in ok(w.c.get("/api/activity"))]
    assert "Coinbase's fees, put right" in titles and titles.count("Found in your Coinbase") == 1


def test_money_moved_outside_is_booked_and_a_shortfall_pauses(w: World, snap: Coinbase) -> None:
    w.on()
    snap.usdc += 100
    snap.coins["SOL"] = Decimal(1)
    w.tick(minutes=6)
    assert (w.free()["cash"], w.free()["qty"]) == (600.0, {"SOL": 1.0})
    snap.usdc -= 250
    w.tick(minutes=6)
    assert w.free()["cash"] == 350.0 and w.status()["matchesBooks"] is True

    with w.env.session() as s:  # money a strategy has, which left the account
        acc = accounts.current_account(s, BOOK_KEY, w.env.clock.now())
        accounts.free_pool(s, acc.id).cash_cents = 0
        s.add(accounts.Pool(account_id=acc.id, key="sub-1", kind="sleeve", cash_cents=35_000,
                            created_at=w.env.clock.now()))
        s.commit()
    snap.usdc = Decimal(100)
    w.tick(minutes=6)
    assert w.status()["matchesBooks"] is False
    assert "Your Coinbase holds less than Osprey's books" in w.inbox()
    assert error(w.trade(20))[0] == 400 and snap.sent == []


def test_an_old_copy_never_undoes_a_trade(w: World, snap: Coinbase) -> None:
    w.on()
    snap.stale = (w.env.clock.now(), snap.usdc, dict(snap.coins))
    w.env.advance(seconds=5)
    ok(w.trade(100))
    w.tick()
    before = w.free()
    w.tick(minutes=6)
    assert w.free() == before and "Left your Coinbase" not in [e["title"] for e in ok(w.c.get("/api/activity"))]
    ok(w.trade(50, "sell"))  # its coins aren't in the copy yet: it waits
    w.tick()
    assert w.last() == ("queued", "no_cash")
    snap.stale = None
    w.tick(seconds=5)
    assert w.last() == ("confirmed", None)


def test_it_never_touches_the_book_of_the_wallet_on_base(w: World) -> None:
    w.on()
    ok(w.trade(100))
    w.tick()
    with w.env.session() as s:
        assert {f.user_key for f in s.scalars(select(Fill))} == {BOOK_KEY}
        assert s.get(User, f"real:{OWNER_DID}") is None
        assert s.get_one(CoinbaseBook, BOOK_KEY).account_id == "acc-link-1"
    assert ok(World.client(w.env, OWNER_DID, "real").get("/api/account"))["free"]["cash"] == 0


# --- strategies, rules and recurring buys ---

def test_a_strategy_in_auto(w: World, env: Env, snap: Coinbase) -> None:
    ok(env.client.post("/api/internal/model-accounts/steady-mix", headers={"Authorization": f"Bearer {ENGINE_TOKEN}"},
                       json={"startedAt": env.clock.now().isoformat(), "startUsd": 10000, "valueUsd": 10000,
                             "maxDrawdownPct": 0, "targets": {"BTC": 0.6, "ETH": 0.4},
                             "at": env.clock.now().isoformat()}))
    w.on()
    ok(w.c.post("/api/permission/grant", json={}))
    sub = ok(w.c.post("/api/subscriptions", json={"strategy": "steady-mix", "allocationUsd": 150, "mode": "auto"}))
    for _ in range(3):
        w.tick(seconds=5)
    assert [s["instrument"]["symbol"] for s in snap.sent] == ["BTC-USDC", "ETH-USDC"]
    sleeve = next(s for s in ok(w.c.get("/api/account"))["sleeves"] if s["subscriptionId"] == sub["id"])
    assert set(sleeve["qty"]) == {"BTC", "ETH"} and sleeve["cash"] >= 0
    w.tick(minutes=6)
    assert w.status()["matchesBooks"] is True


def test_your_own_mix_takes_coins_base_does_not(w: World, env: Env, snap: Coinbase) -> None:
    add_bars(env, {"BTC": 50000, "SOL": 70})
    w.on()
    ok(w.c.post("/api/permission/grant", json={}))
    ok(w.c.post("/api/subscriptions", json={"strategy": "own-mix", "allocationUsd": 100, "mode": "auto",
                                            "settings": {"btcPct": 50, "ethPct": 0, "solPct": 40}}))
    engine_decides(env, "own-mix")
    for _ in range(3):
        w.tick(seconds=5)
    assert {s["instrument"]["symbol"] for s in snap.sent} == {"BTC-USDC", "SOL-USDC"}


def test_a_rule_buys_and_its_stop_loss_sells(w: World, env: Env, snap: Coinbase) -> None:
    w.on()
    ok(w.c.post("/api/permission/grant", json={}))
    t = int((env.clock.now() - timedelta(hours=1)).timestamp()) // 300 * 300
    env.prices.add_candles("ETH", [Candle(t, 2000, 2000, 2000, 2000)])
    ok(w.c.post("/api/rules", json={"template": "price_drop", "mode": "auto", "coins": ["ETH"], "params": {
        "usd": 100, "dropPct": 5, "windowHours": 6, "maxRunsPer30d": 1, "stopLossPct": 3}}))
    for price in (1880, 1880, 1820):
        env.advance(minutes=1)
        env.set_price("ETH", price)
        scheduler.run_job("rules", env.clock.now())
        w.tick()
    assert [s["side"] for s in snap.sent] == ["BUY", "SELL"]
    assert snap.sent[0]["amount"] == snap.sent[1]["amount"] and w.free()["qty"] == {}


def test_a_recurring_buy_and_one_retried_after_coinbase_was_away(w: World, env: Env, snap: Coinbase) -> None:
    w.on()
    ok(w.c.post("/api/permission/grant", json={}))
    ok(w.c.post("/api/recurring", json={"coin": "SOL", "usd": 25, "every": "hour", "mode": "auto"}))
    env.advance(hours=1)
    snap.down = True
    scheduler.run_job("recurring_buys", env.clock.now())
    w.tick()
    w.tick(minutes=30)
    assert w.last()[0] == "expired"
    snap.down = False
    env.advance(minutes=5)
    scheduler.run_job("recurring_retries", env.clock.now())
    w.tick()
    assert [s["instrument"]["symbol"] for s in snap.sent] == ["SOL-USDC"]
    assert w.last() == ("confirmed", None)
