"""Stocks in Demo on an Alpaca paper account (a fake: tests/fakes.py), and the Alpaca adapter on a mock transport."""

import json
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import httpx
import pytest
from conftest import ADMIN_TOKEN, QUIZ_EXPERIENCED, Env, save_fixture, sign_in, take_quiz
from fastapi.testclient import TestClient

from osprey_api import scheduler, stocks
from osprey_api.alpaca import PAPER_URL, AlpacaBroker, AlpacaMarket, key_headers


@pytest.fixture(autouse=True)
def _standard_access(user: TestClient) -> None:
    """Standard access (the quiz's Explorer), so these tests can buy a single stock (test_stock_levels.py)."""
    take_quiz(user, QUIZ_EXPERIENCED)


def buy(user: TestClient, symbol: str = "AAPL", usd: float = 50, **kw: object) -> httpx.Response:
    return user.post("/api/stocks/orders", json={"symbol": symbol, "side": "buy", "usd": usd, **kw})


def activity(user: TestClient) -> list[dict[str, str]]:
    return user.get("/api/activity").json()  # type: ignore[no-any-return]


def test_off_without_a_key(env: Env, user: TestClient) -> None:
    stocks.set_stocks(stocks.StockService(None, None))
    r = user.get("/api/stocks/account")
    assert r.status_code == 503 and r.json()["error"]["code"] == "stocks_off"
    assert buy(user).status_code == 503
    assert user.get("/api/stocks/orders").json() == []
    scheduler.run_job("stock_orders", env.clock.now())  # the job does nothing


def test_search_quotes_and_market(env: Env, user: TestClient) -> None:
    popular = user.get("/api/stocks/search").json()
    assert [s["symbol"] for s in popular] == ["SPY", "VOO", "AAPL", "MSFT"]  # funds first
    assert [s["kind"] for s in popular] == ["fund", "fund", "stock", "stock"]  # for the access tiers
    save_fixture("stock-search", popular)
    assert [s["symbol"] for s in user.get("/api/stocks/search", params={"q": "aa"}).json()] == ["AA", "AAPL"]
    assert [s["symbol"] for s in user.get("/api/stocks/search", params={"q": "vanguard"}).json()] == [
        "BND", "VOO", "VXUS"]
    q = user.get("/api/stocks/quotes", params={"symbols": "aapl,NOPE,SPY"}).json()
    assert [(s["symbol"], s["price"], s["prevClose"]) for s in q] == [("AAPL", 200, 199), ("SPY", 600, 599)]
    m = user.get("/api/stocks/market").json()
    assert m["isOpen"] is True and m["nextOpen"].endswith("Z")
    save_fixture("stock-market", m)


def test_buy_while_open_fills_and_shows_everywhere(env: Env, user: TestClient) -> None:
    r = buy(user, usd=50)
    assert r.status_code == 200, r.text
    order = r.json()
    assert order["status"] == "filled" and order["filledQty"] == 0.25 and order["waitedForOpen"] is False
    assert env.alpaca.placed[0][1:] == ("AAPL", "buy", Decimal("50"), None)  # in dollars, our id
    assert env.alpaca.placed[0][0] == order["id"]

    acc = user.get("/api/stocks/account").json()
    assert acc["owner"] == "osprey" and acc["broker"] == "Alpaca paper"
    assert acc["cash"] == 99950 and acc["freeCash"] == 99950 and acc["equity"] == 100000
    assert acc["positions"][0] | {} == {"symbol": "AAPL", "name": "Apple Inc. Common Stock", "qty": 0.25,
                                        "inMixesQty": 0, "valueUsd": 50, "avgPrice": 200, "price": 200,
                                        "gainUsd": 0}
    save_fixture("stock-account", acc)
    a = activity(user)
    assert [(e["kind"], e["title"]) for e in a[:2]] == [("stock_buy", "Bought $50.00 of AAPL"),
                                                        ("stock_order", "Sent: buy $50.00 of AAPL")]
    orders = user.get("/api/stocks/orders").json()
    assert [o["id"] for o in orders] == [order["id"]]
    save_fixture("stock-orders", orders)
    # The crypto account is untouched: two balances, no conversion.
    assert user.get("/api/account").json()["free"]["cash"] == 10000


def test_order_while_closed_waits_for_the_open(env: Env, user: TestClient) -> None:
    env.alpaca.is_open = False
    order = buy(user, usd=20).json()
    assert order["status"] == "accepted" and order["waitedForOpen"] is True
    assert "waits and fills when the market opens" in activity(user)[0]["detail"]
    scheduler.run_job("stock_orders", env.clock.now())
    assert activity(user)[0]["kind"] == "stock_order"  # still waiting

    env.alpaca.open_market()
    scheduler.run_job("stock_orders", env.advance(minutes=1))
    assert activity(user)[0]["title"] == "Bought $20.00 of AAPL"
    inbox = user.get("/api/inbox").json()
    assert inbox[0]["title"] == "Bought $20.00 of AAPL" and "waited for the market to open" in inbox[0]["body"]
    scheduler.run_job("stock_orders", env.advance(minutes=1))  # nothing new once final
    assert len([e for e in activity(user) if e["kind"] == "stock_buy"]) == 1


def test_sell_checks_and_sell_all(env: Env, user: TestClient) -> None:
    sell = {"symbol": "AAPL", "side": "sell", "usd": 10}
    r = user.post("/api/stocks/orders", json=sell)
    assert r.json()["error"]["code"] == "nothing_to_sell"
    buy(user, usd=100)
    r = user.post("/api/stocks/orders", json=sell | {"usd": 150})
    assert r.json()["error"]["code"] == "over_holding" and "$100.00" in r.json()["error"]["message"]
    r = user.post("/api/stocks/orders", json=sell | {"all": True})
    assert r.status_code == 200 and r.json()["usd"] == 100
    assert env.alpaca.placed[-1][2:] == ("sell", None, Decimal("0.5"))  # every share, not dollars
    assert user.get("/api/stocks/account").json()["positions"] == []
    assert activity(user)[0]["title"] == "Sold $100.00 of AAPL"


def test_every_order_passes_the_checks_first(env: Env, user: TestClient) -> None:
    assert buy(user, symbol="NOPE").json()["error"]["code"] == "unknown_stock"
    assert buy(user, usd=0.5).json()["error"]["code"] == "too_small"
    assert buy(user, usd=200_000).json()["error"]["code"] == "not_enough_cash"  # cash only, never margin

    admin = {"Authorization": f"Bearer {ADMIN_TOKEN}"}
    env.client.post("/api/admin/kill-switch", headers=admin, json={"on": True})
    assert buy(user).json()["error"]["code"] == "kill_switch"
    env.client.post("/api/admin/kill-switch", headers=admin, json={"on": False})

    user.put("/api/me/limits", json={"maxPerTradeUsd": 40, "maxPerDayUsd": 100})
    assert buy(user, usd=50).json()["error"]["code"] == "over_trade_limit"
    assert user.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 40}).status_code == 200
    assert buy(user, usd=40).status_code == 200
    r = buy(user, usd=30)  # 40 of crypto + 40 of stocks today: one limit for both
    assert r.json()["error"]["code"] == "over_day_limit" and "$80.00 traded today" in r.json()["error"]["message"]
    assert user.get("/api/account").json()["tradedTodayUsd"] == 80
    assert len(env.alpaca.placed) == 1  # nothing refused ever reached Alpaca


def test_broker_refusal_and_lost_answers(env: Env, user: TestClient) -> None:
    env.alpaca.refuse = "insufficient buying power"
    r = buy(user)
    assert r.json()["error"] == {"code": "broker_said_no", "message": "Alpaca said no: insufficient buying power."}
    assert activity(user)[0]["title"] == "Not traded: buy $50.00 of AAPL"
    env.alpaca.refuse = None

    env.alpaca.lose_answer = True  # Alpaca got it, but the answer was lost: matched back by our id
    assert buy(user, usd=10).status_code == 400
    env.alpaca.lose_answer = False
    scheduler.run_job("stock_orders", env.clock.now())
    assert activity(user)[0]["title"] == "Bought $10.00 of AAPL"

    env.alpaca.down = True  # never reached Alpaca at all: failed after 5 minutes
    assert buy(user, usd=5).json()["error"]["code"] == "broker_unavailable"
    assert user.get("/api/stocks/account").json()["error"]["code"] == "broker_unavailable"


def test_order_that_never_arrived_is_marked_failed(env: Env, user: TestClient) -> None:
    env.alpaca.is_open, env.alpaca.lose_answer = False, True
    buy(user, usd=10)
    env.alpaca.orders.clear()  # as if Alpaca never had it
    scheduler.run_job("stock_orders", env.advance(minutes=2))
    assert user.get("/api/stocks/orders").json()[0]["status"] == "unknown"  # not yet: it may still turn up
    scheduler.run_job("stock_orders", env.advance(minutes=4))
    assert activity(user)[0]["detail"] == "It never reached the broker."
    assert user.get("/api/stocks/orders").json()[0]["status"] == "failed"


def test_history_keeps_the_latest_trading_day(env: Env, user: TestClient) -> None:
    fri = int(datetime(2026, 11, 27, 15, 0, tzinfo=UTC).timestamp())
    mon = int(datetime(2026, 11, 30, 15, 0, tzinfo=UTC).timestamp())
    env.alpaca.bar_points = [(fri, 190.0), (mon, 199.0), (mon + 300, 200.0)]
    day = user.get("/api/stocks/AAPL/history", params={"range": "1d"}).json()
    assert day["points"] == [{"t": mon, "price": 199.0}, {"t": mon + 300, "price": 200.0}]
    assert len(user.get("/api/stocks/aapl/history", params={"range": "1y"}).json()["points"]) == 3
    assert user.get("/api/stocks/NOPE/history").status_code == 404


# --- the adapter, against Alpaca's documented answers (no network) ---

def test_alpaca_adapter_sends_keys_only_in_headers_to_paper() -> None:
    seen: list[httpx.Request] = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append(req)
        path = req.url.path
        if path == "/v2/orders":
            body = json.loads(req.content)
            return httpx.Response(200, json={"client_order_id": body["client_order_id"], "symbol": body["symbol"],
                                             "side": body["side"], "status": "accepted", "notional": body["notional"],
                                             "qty": None, "filled_qty": "0", "filled_avg_price": None})
        if path == "/v2/clock":
            return httpx.Response(200, json={"timestamp": "2026-12-14T15:00:00-05:00", "is_open": False,
                                             "next_open": "2026-12-15T09:30:00-05:00",
                                             "next_close": "2026-12-15T16:00:00-05:00"})
        if path == "/v2/stocks/snapshots":
            return httpx.Response(200, json={"AAPL": {"latestTrade": {"p": 201.5, "t": "2026-12-14T20:59:59Z"},
                                                      "prevDailyBar": {"c": 199}}, "ZZZ": None})
        if path == "/v2/assets":
            return httpx.Response(200, json=[
                {"symbol": "AAPL", "name": "Apple", "tradable": True, "fractionable": True},
                {"symbol": "BRK.A", "name": "Berkshire", "tradable": True, "fractionable": False}])
        if path == "/v2/orders:by_client_order_id":
            return httpx.Response(404, json={"message": "order not found"})
        return httpx.Response(403, json={"message": "forbidden"})

    headers = key_headers("KEY-ID", "SECRET")
    mock = httpx.MockTransport(handler)
    trading = httpx.Client(base_url=PAPER_URL, transport=mock, headers=headers)
    data = httpx.Client(base_url="https://data.alpaca.markets", transport=mock, headers=headers)
    broker, market = AlpacaBroker(headers, trading), AlpacaMarket(headers, trading, data)

    o = broker.place_order("our-id-1", "AAPL", "buy", notional=Decimal("12.5"))
    assert (o.order_id, o.status, o.notional) == ("our-id-1", "accepted", Decimal("12.50"))
    sent = json.loads(seen[-1].content)
    assert sent == {"symbol": "AAPL", "side": "buy", "type": "market", "time_in_force": "day",
                    "client_order_id": "our-id-1", "notional": "12.50"}
    assert seen[-1].url.host == "paper-api.alpaca.markets"
    assert seen[-1].headers["APCA-API-KEY-ID"] == "KEY-ID" and "SECRET" not in str(seen[-1].url)
    assert broker.order("missing") is None

    c = market.clock()
    assert c.is_open is False and c.next_open == datetime(2026, 12, 15, 14, 30, tzinfo=UTC)
    q = market.quotes(["AAPL", "ZZZ"])
    assert list(q) == ["AAPL"] and q["AAPL"].price == Decimal("201.5") and q["AAPL"].prev_close == 199
    assert seen[-1].url.params["feed"] == "iex"
    assert [a.symbol for a in market.assets()] == ["AAPL"]  # fractionable ones only

    try:
        broker.positions()
    except Exception as e:
        assert "SECRET" not in str(e) and "forbidden" in str(e)
    else:
        raise AssertionError("expected a refusal")


def test_the_accounts_history(env: Env, user: TestClient) -> None:
    rows = [
        {"id": "a1", "activity_type": "FILL", "order_id": "o1", "transaction_time": "2026-12-24T01:30:00Z",
         "type": "fill", "price": "200", "qty": "0.5", "side": "buy", "symbol": "AAPL"},
        {"id": "a2", "activity_type": "FILL", "order_id": "o1", "transaction_time": "2026-12-24T01:29:00Z",
         "type": "partial_fill", "price": "190", "qty": "0.5", "side": "buy", "symbol": "AAPL"},
        {"id": "a3", "activity_type": "DIV", "date": "2026-12-22", "net_amount": "1.02", "symbol": "SPY"},
        {"id": "a4", "activity_type": "CSD", "date": "2026-12-21", "net_amount": "500"},
        {"id": "a5", "activity_type": "CSW", "date": "2026-12-23", "net_amount": "-80"}]
    asked: list[httpx.Request] = []

    def handler(req: httpx.Request) -> httpx.Response:
        asked.append(req)
        return httpx.Response(200, json=rows)

    broker = AlpacaBroker({}, httpx.Client(base_url=PAPER_URL, transport=httpx.MockTransport(handler)))
    moves = broker.history()
    assert asked[0].url.path == "/v2/account/activities"
    # an order filled in two parts is one line, on its New York day; then newest first
    assert [(m.day.isoformat(), m.kind, m.symbol, m.usd) for m in moves] == [
        ("2026-12-23", "buy", "AAPL", 195), ("2026-12-23", "withdrawal", None, 80),
        ("2026-12-22", "dividend", "SPY", Decimal("1.02")), ("2026-12-21", "deposit", None, 500)]
    assert moves[0].qty == 1

    env.alpaca.moves = moves
    shown = user.get("/api/stocks/account-history").json()
    save_fixture("account-history", shown)
    assert shown[0] == {"id": "o1", "day": "2026-12-23", "kind": "buy", "symbol": "AAPL", "qty": 1.0, "usd": 195.0}
    env.alpaca.down = True
    assert user.get("/api/stocks/account-history").json()["error"]["code"] == "broker_unavailable"


def test_the_order_is_recorded_before_it_is_sent(env: Env, user: TestClient) -> None:
    env.alpaca.lose_answer = True
    buy(user, usd=10)
    with env.session() as s:
        from osprey_api.models import StockOrder
        row = s.query(StockOrder).one()
        assert row.status == "unknown" and row.at == env.clock.now() and row.at + timedelta(0) == row.updated_at


def test_buys_waiting_to_fill_keep_their_cash(env: Env, user: TestClient) -> None:
    """The broker's cash drops only when a buy fills, so a buy still waiting keeps its dollars out of free cash: two
    buys queued for the open can't spend the same cash (a paper account would lend the rest)."""
    env.alpaca.cash = Decimal("1000")
    env.alpaca.is_open = False
    assert buy(user, usd=700).status_code == 200
    acc = user.get("/api/stocks/account").json()
    assert acc["cash"] == 1000 and acc["freeCash"] == 300
    r = buy(user, usd=400)
    assert r.json()["error"] == {"code": "not_enough_cash", "message": "You have $300.00 of stock cash free, so this "
                                 "buy wasn't sent. ($700.00 is kept for buys still waiting to fill.)"}
    assert buy(user, usd=300).status_code == 200
    env.alpaca.open_market()
    scheduler.run_job("stock_orders", env.advance(minutes=1))
    assert user.get("/api/stocks/account").json()["freeCash"] == 0


def test_a_connection_that_cant_be_used_never_falls_back_to_osprey(env: Env, user: TestClient) -> None:
    """A connected account whose token can't be read (the key changed) asks for a new sign-in: the order is never
    sent to Osprey's shared account instead."""
    sign_in(env, user)
    with env.session() as db:
        from osprey_api.models import BrokerConnection
        db.query(BrokerConnection).update({"token_enc": "not-a-token"})
        db.commit()
    for r in (buy(user, usd=10), user.get("/api/stocks/account")):
        assert r.status_code == 503
        assert r.json()["error"] == {"code": "broker_signin", "message": "Sign in to Alpaca again in Account."}
    assert env.alpaca.placed == [] and env.oauth.accounts["token-abc"].placed == []
