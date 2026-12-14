"""Connecting a customer's own Alpaca paper account (Alpaca's sign-in, faked: tests/fakes.py). No network."""

from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from conftest import QUIZ_EXPERIENCED, Env, save_fixture, take_quiz
from fastapi.testclient import TestClient
from sqlalchemy import select

from osprey_api import connections, scheduler
from osprey_api.alpaca import AlpacaOAuth
from osprey_api.models import BrokerConnection


@pytest.fixture(autouse=True)
def _standard_access(user: TestClient) -> None:
    """Standard access (the quiz's Explorer), so these tests can buy a single stock (test_stock_levels.py)."""
    take_quiz(user, QUIZ_EXPERIENCED)


def sign_in(env: Env, user: TestClient, code: str = "abc") -> httpx.Response:
    url = user.post("/api/brokers/alpaca/connect").json()["url"]
    state = parse_qs(urlparse(url).query)["state"][0]
    return env.client.get("/api/brokers/alpaca/callback", params={"state": state, "code": code})


def test_connect_trade_in_your_own_account_and_disconnect(env: Env, user: TestClient) -> None:
    s = user.get("/api/brokers/alpaca").json()
    assert s == {"available": True, "connected": False, "connectedAt": None}
    r = sign_in(env, user)
    assert r.status_code == 200 and "is connected" in r.text
    s = user.get("/api/brokers/alpaca").json()
    assert s["connected"] is True
    save_fixture("broker", s)

    acc = user.get("/api/stocks/account").json()
    assert acc["owner"] == "own" and acc["cash"] == 5000  # their own paper account, not Osprey's
    order = user.post("/api/stocks/orders", json={"symbol": "AAPL", "side": "buy", "usd": 20}).json()
    own = env.oauth.accounts["token-abc"]
    assert own.placed[0][0] == order["id"] and env.alpaca.placed == []
    assert "your own paper account" in user.get("/api/activity").json()[0]["detail"]

    other = env.device_client()  # someone without a connection still uses Osprey's
    assert other.get("/api/stocks/account").json()["owner"] == "osprey"

    with env.session() as db:  # the token is stored encrypted
        row = db.scalars(select(BrokerConnection)).one()
        assert "token-abc" not in row.token_enc

    assert user.delete("/api/brokers/alpaca").json()["connected"] is False
    assert user.get("/api/stocks/account").json()["owner"] == "osprey"
    kinds = [e["kind"] for e in user.get("/api/activity").json()]
    assert "broker_disconnected" in kinds and "broker_connected" in kinds


def test_orders_in_your_own_account_are_matched_back(env: Env, user: TestClient) -> None:
    sign_in(env, user)
    own = env.oauth.accounts["token-abc"]
    own.is_open = False
    user.post("/api/stocks/orders", json={"symbol": "AAPL", "side": "buy", "usd": 20})
    own.open_market()
    scheduler.run_job("stock_orders", env.advance(minutes=1))
    assert user.get("/api/activity").json()[0]["title"] == "Bought $20.00 of AAPL"


def test_bad_sign_ins_change_nothing(env: Env, user: TestClient) -> None:
    r = env.client.get("/api/brokers/alpaca/callback", params={"state": "not-ours", "code": "abc"})
    assert r.status_code == 400 and "not ours" in r.text
    assert env.client.get("/api/brokers/alpaca/callback", params={"error": "access_denied"}).status_code == 200
    r = sign_in(env, user, code="bad")
    assert r.status_code == 400 and "invalid code" in r.text

    url = user.post("/api/brokers/alpaca/connect").json()["url"]
    state = parse_qs(urlparse(url).query)["state"][0]
    env.clock.advance(minutes=20)  # too old
    assert env.client.get("/api/brokers/alpaca/callback", params={"state": state, "code": "x"}).status_code == 400
    assert user.get("/api/brokers/alpaca").json()["connected"] is False


def test_connecting_is_off_without_settings(env: Env, user: TestClient) -> None:
    connections.set_oauth(None)
    assert user.get("/api/brokers/alpaca").json()["available"] is False
    assert user.post("/api/brokers/alpaca/connect").json()["error"]["code"] == "connect_off"


def test_alpaca_oauth_adapter() -> None:
    seen: list[httpx.Request] = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append(req)
        return httpx.Response(200, json={"access_token": "tok", "token_type": "bearer", "scope": "trading"})

    o = AlpacaOAuth("client-1", "SECRET", "http://localhost:8000/api/brokers/alpaca/callback",
                    httpx.Client(transport=httpx.MockTransport(handler)))
    q = parse_qs(urlparse(o.authorize_url("st")).query)
    assert q["env"] == ["paper"] and q["response_type"] == ["code"] and q["state"] == ["st"]
    assert "SECRET" not in o.authorize_url("st")
    assert o.exchange("the-code") == "tok"
    assert seen[0].url == "https://api.alpaca.markets/oauth/token"
    assert parse_qs(seen[0].content.decode())["grant_type"] == ["authorization_code"]
    assert o.broker("tok").client.headers["Authorization"] == "Bearer tok"
    assert str(o.broker("tok").client.base_url).startswith("https://paper-api.alpaca.markets")

