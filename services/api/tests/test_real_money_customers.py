"""Real money for stocks for invited customers (osprey_api/realmoney.py, connections.py; owner, 2026-12-20): the invite
list, connecting their own live Alpaca account with Alpaca's sign-in (faked: FakeOAuth.live_broker), their own switch
and caps, and no crossing between customers, the owner's account or paper. No network.

The owner's own path (the server's live key) is tested in test_real_money.py and works as before.
"""

import dataclasses
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from conftest import QUIZ_EXPERIENCED, Env, save_fixture, take_quiz
from fakes import FakeAlpaca
from fastapi.testclient import TestClient
from sqlalchemy import select

from osprey_api import connections, realmoney, stocks
from osprey_api.config import get_settings, set_settings
from osprey_api.main import create_app
from osprey_api.models import LiveBrokerConnection, RealMoneySwitch, StockOrder

ANN, BEN = "did:privy:ann-1", "did:privy:ben-2"
OWNER_DID = "did:privy:owner-1"
ON = {"on": True, "confirm": "REAL MONEY"}


def invite(*dids: str, **changes: Any) -> None:
    """The invite list (and any other .env change), with the caps at 100 and 500 unless `changes` says otherwise."""
    caps = {"real_money_max_trade_usd": 100.0, "real_money_max_total_usd": 500.0}
    set_settings(dataclasses.replace(get_settings(), real_money_invited_dids=", ".join(dids), **{**caps, **changes}))


def customer(env: Env, did: str) -> TestClient:
    """A customer signed in with Privy, through the tunnel (not the port forward), with Standard access."""
    c = env.privy_client(did)
    take_quiz(c, QUIZ_EXPERIENCED)
    return c


def connect_live(env: Env, c: TestClient, code: str = "ann") -> httpx.Response:
    """Alpaca's sign-in for a live account: the token is "token-<code>" (FakeOAuth)."""
    r = c.post("/api/brokers/alpaca/live/connect")
    assert r.status_code == 200, r.text
    url = r.json()["url"]
    assert "env=live" in url
    state = parse_qs(urlparse(url).query)["state"][0]
    assert state.startswith("live-")
    return env.client.get("/api/brokers/alpaca/callback", params={"state": state, "code": code})


def live_of(env: Env, code: str) -> FakeAlpaca:
    return env.oauth.live_accounts["token-" + code]


def ok(r: httpx.Response) -> dict[str, Any]:
    assert r.status_code == 200, r.text
    out: dict[str, Any] = r.json()
    return out


def error(r: httpx.Response) -> tuple[int, str]:
    return r.status_code, r.json()["error"]["code"]


def money(c: TestClient) -> dict[str, Any]:
    out: dict[str, Any] = c.get("/api/stocks/real-money").json()
    return out


def buy(c: TestClient, usd: float, symbol: str = "SPY", **kw: Any) -> httpx.Response:
    return c.post("/api/stocks/orders", json={"symbol": symbol, "side": "buy", "usd": usd, **kw})


def titles(c: TestClient) -> dict[str, str]:
    return {e["title"]: e["detail"] for e in c.get("/api/activity").json()}


@pytest.fixture
def ann(env: Env) -> TestClient:
    invite(ANN, BEN)
    return customer(env, ANN)


def test_nobody_is_invited_by_default_and_nothing_hints_at_it(env: Env) -> None:
    c = customer(env, ANN)
    assert c.get("/api/brokers/alpaca").json()["live"] == {"available": False}
    assert money(c) == {"available": False}
    assert c.post("/api/brokers/alpaca/live/connect").status_code == 404
    assert c.post("/api/stocks/real-money", json=ON).status_code == 404
    assert c.post("/api/stocks/real-money/caps", json={"maxTradeUsd": 10}).status_code == 404
    assert ok(buy(c, 10, realMoney=True))["owner"] == "osprey"  # the flag is ignored: nothing tells them

    invite(BEN)  # someone else is invited, and a device user never is
    assert money(c) == {"available": False}
    device = env.device_client()
    assert device.post("/api/brokers/alpaca/live/connect").status_code == 404
    assert not realmoney.allowed("device:" + ANN) and not realmoney.invited("privy:" + OWNER_DID)


def test_the_invite_list_reads_only_privy_dids() -> None:
    invite("did:privy:a", "nonsense", "", "did:privy:")
    set_settings(dataclasses.replace(get_settings(), real_money_invited_dids="did:privy:a,did:privy:b did:privy:c"))
    assert realmoney.invited_dids() == {"did:privy:a", "did:privy:b", "did:privy:c"}
    set_settings(dataclasses.replace(get_settings(), real_money_invited_dids="did:privy:a nonsense did:privy:"))
    assert realmoney.invited_dids() == {"did:privy:a"}
    assert not realmoney.everyone_invited() and not realmoney.invited("privy:did:privy:b")


def test_all_invites_every_privy_user_but_never_the_owner_or_a_device(env: Env) -> None:
    invite("ALL", real_money_privy_did=OWNER_DID)
    assert realmoney.everyone_invited() and realmoney.invited_dids() == frozenset()
    assert realmoney.invited("privy:" + ANN) and realmoney.invited("privy:" + BEN)
    assert not realmoney.invited("privy:" + OWNER_DID)
    for key in ("device:" + ANN, "real:" + ANN, "privy:", "privy:did:privy:", "privy:someone"):
        assert not realmoney.invited(key)
    ann = customer(env, ANN)  # nobody listed by name: Ann connects, turns on and trades in her own account
    assert ann.get("/api/brokers/alpaca").json()["live"]["available"] is True
    connect_live(env, ann)
    ok(ann.post("/api/stocks/real-money", json=ON))
    assert ok(buy(ann, 50, realMoney=True))["owner"] == "real"
    assert [p[1] for p in live_of(env, "ann").placed] == ["SPY"]
    assert error(buy(ann, 150, realMoney=True))[1] == "real_money_cap"  # the same caps

    invite()  # nobody again: it reads as off at once (and is turned off for good at the next start, as below)
    assert money(ann) == {"available": False}


def test_an_invited_customer_connects_turns_on_and_trades_in_their_own_live_account(env: Env,
                                                                                    ann: TestClient) -> None:
    assert ann.get("/api/brokers/alpaca").json()["live"] == {"available": True, "connected": False,
                                                              "connectedAt": None}
    assert money(ann) == {"available": True, "on": False, "account": False, "maxTradeUsd": 100, "maxTotalUsd": 500,
                          "limitTradeUsd": 100, "limitTotalUsd": 500, "usedUsd": None}
    assert error(ann.post("/api/stocks/real-money", json=ON)) == (409, "real_money_no_account")

    page = connect_live(env, ann)
    assert page.status_code == 200 and "real-money Alpaca account is connected" in page.text
    broker = ann.get("/api/brokers/alpaca").json()
    assert broker["live"]["connected"] is True
    assert broker["connected"] is False  # the paper connection is separate
    save_fixture("broker-live", broker)
    with env.session() as s:
        row = s.scalars(select(LiveBrokerConnection)).one()
        assert row.user_key == "privy:" + ANN and "token-ann" not in row.token_enc
    assert titles(ann)["Connected your real-money Alpaca account"].startswith("Real money stays off until you turn")
    assert money(ann)["account"] is True and money(ann)["on"] is False
    assert ok(buy(ann, 10))["owner"] == "osprey"  # still paper until the switch is on

    assert error(ann.post("/api/stocks/real-money", json={"on": True, "confirm": "real money"}))[1] == \
        "real_money_confirm"
    on = ok(ann.post("/api/stocks/real-money", json=ON))  # through the tunnel: their own account, their own login
    assert (on["on"], on["usedUsd"]) == (True, 0)
    sent = ok(buy(ann, 50, realMoney=True))
    assert sent["owner"] == "real"
    mine = live_of(env, "ann")
    assert [p[1] for p in mine.placed] == ["SPY"] and len(env.alpaca.placed) == 1  # the earlier paper order only
    assert "in your real-money account at Alpaca" in ann.get("/api/activity").json()[0]["detail"]
    assert money(ann)["usedUsd"] == 50


def test_customers_never_reach_each_others_or_the_owners_accounts(env: Env, ann: TestClient) -> None:
    ben = customer(env, BEN)
    connect_live(env, ann, "ann")
    connect_live(env, ben, "ben")
    ok(ann.post("/api/stocks/real-money", json=ON))
    ok(ben.post("/api/stocks/real-money", json=ON))
    ok(buy(ann, 20, realMoney=True))
    ok(buy(ben, 30, "AAPL", realMoney=True))
    assert [p[1] for p in live_of(env, "ann").placed] == ["SPY"]
    assert [p[1] for p in live_of(env, "ben").placed] == ["AAPL"]
    assert env.alpaca.placed == []

    with env.session() as s:
        ann_live = realmoney.broker(s, "privy:" + ANN)
        ben_live = realmoney.broker(s, "privy:" + BEN)
        assert ann_live is live_of(env, "ann") and ben_live is live_of(env, "ben")
        assert realmoney.is_live(ann_live) and not realmoney.is_live(env.alpaca)
        with pytest.raises(realmoney.Refused):  # Ann's real order to Ben's account
            stocks.send(s, "privy:" + ANN, "real", ben_live, "SPY", "buy", 1000, None, env.clock.now())
        with pytest.raises(realmoney.Refused):  # a paper order to a live account
            stocks.send(s, "privy:" + ANN, "osprey", ann_live, "SPY", "buy", 1000, None, env.clock.now())
        for o in s.scalars(select(StockOrder).where(StockOrder.owner == "real")):
            assert stocks.broker_of(s, o) is (ann_live if o.user_key == "privy:" + ANN else ben_live)
    assert len(live_of(env, "ann").placed) == 1 and len(live_of(env, "ben").placed) == 1


def test_the_caps_hold_for_each_customer_and_they_can_set_their_own_lower(env: Env, ann: TestClient) -> None:
    connect_live(env, ann)
    ok(ann.post("/api/stocks/real-money", json=ON))
    assert error(buy(ann, 150, realMoney=True))[1] == "real_money_cap"
    for _ in range(5):
        ok(buy(ann, 100, realMoney=True))
    assert error(buy(ann, 1, realMoney=True))[1] == "real_money_cap"  # $500 in stocks already
    assert money(ann)["usedUsd"] == 500

    ben = customer(env, BEN)  # Ben's caps are his own
    connect_live(env, ben, "ben")
    ok(ben.post("/api/stocks/real-money", json=ON))
    assert error(ben.post("/api/stocks/real-money/caps", json={"maxTradeUsd": 150}))[1] == "real_money_cap_limit"
    assert error(ben.post("/api/stocks/real-money/caps", json={"maxTotalUsd": 600}))[1] == "real_money_cap_limit"
    lower = ok(ben.post("/api/stocks/real-money/caps", json={"maxTradeUsd": 20, "maxTotalUsd": 50}))
    assert (lower["maxTradeUsd"], lower["maxTotalUsd"], lower["limitTradeUsd"]) == (20, 50, 100)
    save_fixture("real-money-own-caps", lower)
    assert titles(ben)["Changed your real-money caps"].startswith("Real money is now capped at $20 a trade and $50")
    assert error(buy(ben, 30, realMoney=True))[1] == "real_money_cap"
    ok(buy(ben, 20, realMoney=True))
    ok(buy(ben, 20, realMoney=True))
    assert error(buy(ben, 20, realMoney=True))[1] == "real_money_cap"  # $60 would pass his own $50
    assert money(ann)["maxTradeUsd"] == 100  # Ann's are unchanged
    back = ok(ben.post("/api/stocks/real-money/caps", json={}))  # back to the server's
    assert (back["maxTradeUsd"], back["maxTotalUsd"]) == (100, 500)

    invite(ANN, BEN, real_money_max_trade_usd=10.0)  # the server's go below Ben's own: the lower one holds
    assert money(ben)["maxTradeUsd"] == 10


def test_a_paper_account_signed_in_as_live_is_never_kept(env: Env, ann: TestClient) -> None:
    page = connect_live(env, ann, "paper-acct")
    assert page.status_code == 400 and "reach a live account" in page.text
    assert ann.get("/api/brokers/alpaca").json()["live"]["connected"] is False
    with env.session() as s:
        assert s.scalars(select(LiveBrokerConnection)).all() == []
    # and a paper sign-in's state can't finish as a live one, or the other way round
    url = ann.post("/api/brokers/alpaca/connect").json()["url"]
    state = parse_qs(urlparse(url).query)["state"][0]
    assert not state.startswith("live-")
    env.client.get("/api/brokers/alpaca/callback", params={"state": state, "code": "ann"})
    assert ann.get("/api/brokers/alpaca").json()["live"]["connected"] is False
    assert ann.get("/api/brokers/alpaca").json()["connected"] is True


def test_disconnecting_turns_real_money_off_and_stops_following(env: Env, ann: TestClient) -> None:
    connect_live(env, ann)
    ok(ann.post("/api/stocks/real-money", json=ON))
    mine = live_of(env, "ann")
    mine.is_open = False  # the order waits for the open
    ok(buy(ann, 40, realMoney=True))
    rec = ok(ann.post("/api/stocks/recurring", json={"symbol": "VOO", "usd": 20, "every": "day", "realMoney": True}))

    status = ok(ann.delete("/api/brokers/alpaca/live"))
    assert status["live"] == {"available": True, "connected": False, "connectedAt": None}
    assert money(ann)["on"] is False and money(ann)["account"] is False
    t = titles(ann)
    assert t["Turned off real money for stocks"].startswith("You disconnected your real-money account, so real money")
    assert "Orders already sent still go through at Alpaca" in t["Disconnected your real-money Alpaca account"]
    assert any(k.startswith("No longer followed: buy $40.00 of SPY") for k in t)
    assert rec["realMoney"] is True and ann.get("/api/stocks/recurring").json() == []  # it stopped
    assert len(mine.placed) == 1  # nothing was sold
    assert ok(buy(ann, 10))["owner"] == "osprey"
    assert error(ann.post("/api/stocks/real-money", json=ON)) == (409, "real_money_no_account")


def test_connecting_another_live_account_turns_real_money_off_first(env: Env, ann: TestClient) -> None:
    connect_live(env, ann, "ann")
    ok(ann.post("/api/stocks/real-money", json=ON))
    ok(buy(ann, 10, realMoney=True))
    connect_live(env, ann, "ann2")
    assert money(ann)["on"] is False
    assert titles(ann)["Turned off real money for stocks"].startswith("You connected another real-money account")
    ok(ann.post("/api/stocks/real-money", json=ON))
    ok(buy(ann, 10, realMoney=True))
    assert len(live_of(env, "ann").placed) == 1 and len(live_of(env, "ann2").placed) == 1


def test_taken_off_the_invite_list_turns_it_off_at_the_next_start(env: Env, ann: TestClient) -> None:
    connect_live(env, ann)
    ok(ann.post("/api/stocks/real-money", json=ON))
    invite(BEN)  # Ann is taken off: it reads as off at once, and is turned off for good at the next start
    assert money(ann) == {"available": False}
    assert ok(buy(ann, 10))["owner"] == "osprey"
    create_app(get_settings(), env.clock, env.feed, env.privy.jwks, stock_market=env.alpaca, stock_broker=env.alpaca,
               oauth=env.oauth)
    with env.session() as s:
        row = s.get(RealMoneySwitch, "privy:" + ANN)
        assert row is not None and row.is_on is False
    assert "Real money isn't set up on the server any more" in titles(ann)["Turned off real money for stocks"]
    invite(ANN, BEN)  # back on the list: off until they type REAL MONEY again
    assert money(ann)["on"] is False and money(ann)["account"] is True

    # a sign-in started while invited doesn't finish after being taken off
    url = ok(ann.post("/api/brokers/alpaca/live/connect"))["url"]
    invite(BEN)
    page = env.client.get("/api/brokers/alpaca/callback",
                          params={"state": parse_qs(urlparse(url).query)["state"][0], "code": "late"})
    assert page.status_code == 400 and "available for this account" in page.text
    assert "token-late" not in env.oauth.live_accounts


def test_a_lost_token_key_turns_it_off_at_the_next_start(env: Env, ann: TestClient) -> None:
    connect_live(env, ann)
    ok(ann.post("/api/stocks/real-money", json=ON))
    create_app(dataclasses.replace(get_settings(), broker_token_key="another-key"), env.clock, env.feed,
               env.privy.jwks, stock_market=env.alpaca, stock_broker=env.alpaca, oauth=env.oauth)
    assert money(ann)["on"] is False and money(ann)["account"] is False


def test_the_kill_switch_stops_customers_real_orders(env: Env, ann: TestClient) -> None:
    from conftest import ADMIN_TOKEN

    connect_live(env, ann)
    ok(ann.post("/api/stocks/real-money", json=ON))
    admin = {"Authorization": f"Bearer {ADMIN_TOKEN}"}
    env.client.post("/api/admin/kill-switch", headers=admin, json={"on": True})
    assert error(buy(ann, 10, realMoney=True))[1] == "kill_switch"
    env.client.post("/api/admin/kill-switch", headers=admin, json={"on": False})
    assert live_of(env, "ann").placed == []


def test_the_owner_keeps_the_key_path_and_never_the_invite_path(env: Env) -> None:
    invite(ANN, OWNER_DID, real_money_privy_did=OWNER_DID)
    owner = env.privy_client(OWNER_DID)
    assert not realmoney.invited("privy:" + OWNER_DID)
    assert owner.post("/api/brokers/alpaca/live/connect").status_code == 404
    assert owner.get("/api/brokers/alpaca").json()["live"] == {"available": False}
    with env.session() as s:  # the owner's account comes from the server's key only (test_real_money.py)
        assert connections.live_broker(s, "privy:" + OWNER_DID) is None
