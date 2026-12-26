"""A customer's own broker through SnapTrade (osprey_api/brokerlinks.py, snaptrade.py), with SnapTrade's API faked at
the HTTP level. No network."""

import dataclasses
import json
import logging
from collections.abc import Iterator
from typing import Any
from urllib.parse import parse_qs

import httpx
import pytest
from conftest import Env, save_fixture
from sqlalchemy import select

from osprey_api import brokerlinks
from osprey_api.config import get_settings, set_settings
from osprey_api.models import LinkedBroker, SnapTradeUser
from osprey_api.snaptrade import SnapTrade, signature

OWNER, ANN, BEN = "did:privy:owner-1", "did:privy:ann-1", "did:privy:ben-2"
KEY = "consumer-key"


def _broker(slug: str, name: str, **changes: Any) -> dict[str, Any]:
    return {"slug": slug, "name": name, "display_name": name, "enabled": True, "allows_trading": True,
            "maintenance_mode": False, **changes}


class FakeSnap:
    """SnapTrade: users with secrets, their connections (`link` is the customer finishing the connect page)."""

    def __init__(self) -> None:
        self.users: dict[str, str] = {}
        self.links: dict[str, list[dict[str, Any]]] = {}
        self.calls: list[tuple[str, str]] = []
        self.logins: list[dict[str, Any]] = []
        self.down = self.money_down = self.slow_delete = False
        self.net: dict[str, Any] | None = {"amount": "114.72", "currency": "USD"}
        self.extra: list[dict[str, Any]] = []
        self.brokerages = [
            _broker("COINBASE", "Coinbase"), _broker("WEBULL-US", "Webull US"), _broker("ETRADE", "E*TRADE"),
            _broker("WEBULL-CA", "Webull Canada"), _broker("ROBINHOOD", "Robinhood", allows_trading=False),
            _broker("KRAKEN", "Kraken", maintenance_mode=True), _broker("STAKE", "Stake Australia")]

    def link(self, slug: str = "COINBASE", n: int = 1) -> str:
        user = list(self.users)[-1]
        b = next(b for b in self.brokerages if b["slug"] == slug)
        self.links[user].append({"id": f"link-{n}", "brokerage": b, "type": "trade", "disabled": False})
        return f"link-{n}"

    def __call__(self, req: httpx.Request) -> httpx.Response:
        path, query = req.url.path, req.url.query.decode()
        q = {k: v[0] for k, v in parse_qs(query).items()}
        body: Any = json.loads(req.content) if req.content else None
        self.calls.append((req.method, path))
        if self.down:
            raise httpx.ConnectError("down")
        assert req.headers["Signature"] == signature(KEY, path, query, body) and q["clientId"] == "client-1"
        user = q.get("userId", "")
        if path == "/brokerages":
            return httpx.Response(200, json=self.brokerages)
        if path == "/snapTrade/registerUser":
            self.users[body["userId"]] = f"secret-{len(self.users)}"
            self.links[body["userId"]] = []
            return httpx.Response(200, json={"userId": body["userId"], "userSecret": self.users[body["userId"]]})
        if path == "/snapTrade/deleteUser":
            return httpx.Response(200 if self.users.pop(user, None) else 404, json={})
        if self.users.get(user) != q.get("userSecret"):
            return httpx.Response(401, json={"detail": "no"})
        if path == "/snapTrade/login":
            self.logins.append(body)
            return httpx.Response(200, json={"redirectURI": "https://app.snaptrade.com/connect?token=t"})
        if path == "/authorizations":
            return httpx.Response(200, json=self.links[user])
        if req.method == "DELETE" and path.startswith("/connection/"):
            if not self.slow_delete:
                self.links[user] = [c for c in self.links[user] if c["id"] != path.split("/")[2]]
            return httpx.Response(200, json={})
        if path.startswith("/connections/"):
            i = path.split("/")[2]
            assert i in [c["id"] for c in self.links[user]]
            return httpx.Response(200, json={"results": [
                {"id": f"acc-{i}", "kind": "investment", "display_name": "Primary", "status": "open",
                 "masked_account_number": "****8443"},
                {"id": "old", "kind": "investment", "status": "closed", "masked_account_number": "****0000"}]})
        if path.endswith("/transactions"):
            assert (path, q["limit"]) == ("/accounts/acc-link-1/transactions", "100")
            coin, option = {"kind": "crypto", "raw_symbol": "BTC"}, {"kind": "option", "raw_symbol": "F"}
            row = {"instrument": None, "priced_in": {"kind": "cash", "code": "USD"}, "units": "0"}
            return httpx.Response(200, json={"data": [
                row | {"transaction_id": "t1", "type": "BUY", "date": "2026-12-23T15:00:00Z", "instrument": coin,
                       "units": "0.001", "amount": "-50.45"},
                row | {"transaction_id": "t2", "type": "BUY", "date": "2026-12-23T14:00:00Z", "instrument": option,
                       "units": "1", "amount": "-5"},
                row | {"transaction_id": "t3", "type": "WITHDRAWAL", "date": "2026-12-22T15:00:00Z", "amount": "-20"},
                row | {"transaction_id": "t4", "type": "CONTRIBUTION", "date": "2026-12-21T15:00:00Z",
                       "amount": "90", "priced_in": {"kind": "cash", "code": "EUR"}},
                row | {"transaction_id": "t5", "type": "CONTRIBUTION", "date": "2026-12-20T15:00:00Z",
                       "amount": "70", "priced_in": None}], "pagination": {}})
        if self.money_down:
            return httpx.Response(425, json={"detail": "still loading"})
        if path.endswith("/balances/v2"):
            return httpx.Response(200, json={"cash": [{"currency": "USD", "amount": "12.50"}], "net_value": self.net})
        assert path.endswith("/positions/all")
        return httpx.Response(200, json={"results": [
            {"instrument": {"kind": "crypto", "raw_symbol": "USDC", "symbol": "USDC"}, "units": "30", "price": "1"},
            {"instrument": {"kind": "stock", "raw_symbol": "F", "description": "Ford Motor"}, "units": "2",
             "price": "11.111"},
            {"instrument": {"kind": "crypto", "raw_symbol": "BTC", "description": "Bitcoin"}, "units": "0.001",
             "price": "50000"},
            {"instrument": {"kind": "stock", "raw_symbol": "ODD"}, "units": "1", "price": None},
            {"instrument": {"kind": "mutualfund", "raw_symbol": "SWEEP"}, "units": "12.5", "price": "1",
             "cash_equivalent": True}, *self.extra]})


@pytest.fixture
def snap(env: Env) -> Iterator[FakeSnap]:
    fake = FakeSnap()
    brokerlinks.set_snaptrade(SnapTrade("client-1", KEY, httpx.Client(transport=httpx.MockTransport(fake))))
    set_settings(dataclasses.replace(get_settings(), real_money_privy_did=OWNER))
    yield fake
    brokerlinks.set_snaptrade(None)


def for_everyone() -> None:
    set_settings(dataclasses.replace(get_settings(), snaptrade_for="all"))


def test_connect_see_the_money_and_disconnect(env: Env, snap: FakeSnap) -> None:
    owner = env.privy_client(OWNER)
    s = owner.get("/api/brokers/linked").json()
    assert s["links"] == []
    # only brokers it can trade at, that are open, and in the US
    assert s["brokers"] == [{"id": "COINBASE", "name": "Coinbase", "trades": ["crypto", "stocks"]},
                            {"id": "ETRADE", "name": "E*TRADE", "trades": ["stocks"]},
                            {"id": "WEBULL-US", "name": "Webull", "trades": ["stocks"]}]
    r = owner.post("/api/brokers/linked/connect", json={"broker": "COINBASE"})
    assert r.json() == {"url": "https://app.snaptrade.com/connect?token=t"}
    assert snap.logins == [{"broker": "COINBASE", "connectionType": "trade"}]
    link = snap.link()

    s = owner.get("/api/brokers/linked").json()
    save_fixture("broker-links", s)
    [c] = s["links"]
    assert (c["name"], c["working"], c["canTrade"]) == ("Coinbase", True, True)
    [a] = c["accounts"]  # not the closed one
    assert (a["number"], a["cash"], a["total"]) == ("****8443", 42.5, 114.72)  # 12.50 + 30 USDC; + 22.22 + 50
    assert [(h["symbol"], h["value"]) for h in a["holdings"]] == [("BTC", 50.0), ("F", 22.22), ("ODD", None)]

    owner.get("/api/brokers/linked")
    titles = [e["title"] for e in owner.get("/api/activity").json()]
    assert titles.count("Connected your Coinbase account") == 1

    snap.slow_delete = True  # SnapTrade takes a moment: it's gone from the app at once, and not "connected" again
    assert owner.delete(f"/api/brokers/linked/{link}").status_code == 200
    assert owner.get("/api/brokers/linked").json()["links"] == []
    snap.links[next(iter(snap.users))] = []
    assert owner.get("/api/brokers/linked").json()["links"] == []
    titles = [e["title"] for e in owner.get("/api/activity").json()]
    assert titles[0] == "Disconnected your Coinbase account"
    assert titles.count("Connected your Coinbase account") == 1
    with env.session() as db:
        assert db.scalars(select(LinkedBroker)).all() == []


def test_an_accounts_history(env: Env, snap: FakeSnap) -> None:
    set_settings(dataclasses.replace(get_settings(), snaptrade_for="all"))
    owner, ann = env.privy_client(OWNER), env.privy_client(ANN)
    owner.post("/api/brokers/linked/connect", json={"broker": "COINBASE"})
    link = snap.link()
    owner.get("/api/brokers/linked")
    at = f"/api/brokers/linked/{link}/accounts/acc-{link}/history"
    # not the option; an amount in euros, or in a currency nobody named, isn't shown as dollars
    assert [(m["day"], m["kind"], m["symbol"], m["qty"], m["usd"]) for m in owner.get(at).json()] == [
        ("2026-12-23", "buy", "BTC", 0.001, 50.45), ("2026-12-22", "withdrawal", None, None, 20.0),
        ("2026-12-21", "deposit", None, None, None), ("2026-12-20", "deposit", None, None, None)]
    ann.post("/api/brokers/linked/connect", json={"broker": "COINBASE"})
    assert ann.get(at).status_code == 404  # someone else's
    snap.down = True
    assert owner.get(at).json()["error"]["code"] == "broker_unreachable"


def test_only_dollars_are_added_up(env: Env, snap: FakeSnap) -> None:
    owner = env.privy_client(OWNER)
    owner.post("/api/brokers/linked/connect", json={"broker": "COINBASE"})
    snap.link()
    snap.net = None  # no figure from the broker, and ODD has no price: no total, rather than a wrong one
    snap.extra = [
        {"instrument": {"kind": "option", "raw_symbol": "OPT", "multiplier": "100"}, "units": "2", "price": "3"},
        {"instrument": {"kind": "stock", "raw_symbol": "HK"}, "units": "1", "price": "100", "currency": "HKD"},
        {"instrument": {"kind": "future", "raw_symbol": "ESM27"}, "units": "1", "price": "7000"}]
    [a] = owner.get("/api/brokers/linked").json()["links"][0]["accounts"]
    assert a["total"] is None and a["cash"] == 42.5
    values = {h["symbol"]: h["value"] for h in a["holdings"]}
    assert (values["OPT"], values["HK"], values["ESM27"]) == (600.0, None, None)


def test_off_for_customers_until_it_is_opened(env: Env, snap: FakeSnap) -> None:
    ann, device = env.privy_client(ANN), env.device_client()
    paper = env.privy_client(OWNER)
    paper.headers["X-Osprey-Book"] = "paper"
    for c in (ann, device, paper):
        assert c.get("/api/brokers/linked").json() == {"available": False}
        assert c.post("/api/brokers/linked/connect", json={"broker": "COINBASE"}).status_code == 404
        assert c.delete("/api/brokers/linked/link-1").status_code == 404
    assert snap.calls == []
    for_everyone()
    theirs = ann.get("/api/brokers/linked").json()
    assert theirs["available"] is True
    assert [b["trades"] for b in theirs["brokers"]] == [[], [], []]  # to look at, until a broker was tried
    assert device.get("/api/brokers/linked").json() == paper.get("/api/brokers/linked").json() == {"available": False}


def test_customers_never_reach_each_others_broker(env: Env, snap: FakeSnap) -> None:
    for_everyone()
    ann, ben = env.privy_client(ANN), env.privy_client(BEN)
    ann.post("/api/brokers/linked/connect", json={"broker": "COINBASE"})
    link = snap.link()
    assert len(ann.get("/api/brokers/linked").json()["links"]) == 1
    ben.post("/api/brokers/linked/connect", json={"broker": "COINBASE"})
    assert ben.get("/api/brokers/linked").json()["links"] == []
    assert ben.delete(f"/api/brokers/linked/{link}").status_code == 404
    assert len(ann.get("/api/brokers/linked").json()["links"]) == 1
    with env.session() as db:  # secrets are encrypted, and SnapTrade isn't told who it is
        rows = db.scalars(select(SnapTradeUser)).all()
        assert len(rows) == 2 and all("secret-" not in r.secret_enc and "privy" not in r.snap_id for r in rows)


def test_one_snaptrade_user_and_a_new_one_when_the_key_changed(env: Env, snap: FakeSnap) -> None:
    owner = env.privy_client(OWNER)
    owner.post("/api/brokers/linked/connect", json={"broker": "COINBASE"})
    owner.post("/api/brokers/linked/connect", json={"broker": "ETRADE", "reconnect": "link-9"})
    assert len(snap.users) == 1 and snap.logins[1]["reconnect"] == "link-9"
    first = next(iter(snap.users))
    set_settings(dataclasses.replace(get_settings(), broker_token_key="another-key"))
    assert owner.get("/api/brokers/linked").json()["links"] == []
    assert owner.post("/api/brokers/linked/connect", json={"broker": "COINBASE"}).status_code == 200
    assert len(snap.users) == 1 and first not in snap.users  # the old one is deleted at SnapTrade


def test_money_is_asked_once_a_minute_and_sooner_while_loading(env: Env, snap: FakeSnap) -> None:
    owner = env.privy_client(OWNER)
    owner.post("/api/brokers/linked/connect", json={"broker": "COINBASE"})
    snap.link()
    snap.money_down = True
    assert owner.get("/api/brokers/linked").json()["links"][0]["accounts"][0]["loaded"] is False
    snap.money_down = False
    env.clock.advance(seconds=11)
    assert owner.get("/api/brokers/linked").json()["links"][0]["accounts"][0]["loaded"] is True
    asked = [p for _, p in snap.calls].count("/accounts/acc-link-1/balances/v2")
    env.clock.advance(seconds=30)
    owner.get("/api/brokers/linked")
    assert [p for _, p in snap.calls].count("/accounts/acc-link-1/balances/v2") == asked
    env.clock.advance(seconds=31)
    owner.get("/api/brokers/linked")
    assert [p for _, p in snap.calls].count("/accounts/acc-link-1/balances/v2") == asked + 1


def test_errors_are_plain_and_never_hold_a_secret(env: Env, snap: FakeSnap, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG, logger="osprey_api")
    owner = env.privy_client(OWNER)
    r = owner.post("/api/brokers/linked/connect", json={"broker": "ROBINHOOD"})
    assert r.status_code == 400 and r.json()["error"]["code"] == "unknown_broker" and snap.users == {}
    owner.post("/api/brokers/linked/connect", json={"broker": "COINBASE"})
    link = snap.link()
    owner.get("/api/brokers/linked")
    snap.down = True
    for r in (owner.get("/api/brokers/linked"), owner.delete(f"/api/brokers/linked/{link}")):
        assert r.status_code == 502 and r.json()["error"]["code"] == "broker_unreachable"
    assert "secret-" not in caplog.text and "snaptrade GET authorizations: ConnectError" in caplog.text
    snap.down = False
    assert len(owner.get("/api/brokers/linked").json()["links"]) == 1  # a failed disconnect keeps it
