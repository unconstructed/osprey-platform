"""Real money for stocks, the owner only (osprey_api/realmoney.py): the server's config, the allowlist, the switch,
the caps in stocks.send, owner "real" through hand orders, stock mixes, stock rules and recurring buys, and no crossing
between paper and real either way. The live account is a FakeAlpaca (tests/fakes.py); no network.

The test clock starts on Monday 2026-11-30 at 07:00 New York (12:00 UTC); the trading window is 10:00 to 15:45.
"""

import dataclasses
import logging
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any

import httpx
import pytest
from conftest import (
    ADMIN_TOKEN,
    APP_ID,
    QUIZ_EXPERIENCED,
    T0,
    Env,
    FakeFeed,
    FakePrivy,
    add_rule_test,
    engine_round,
    rule_round,
    save_fixture,
    sign_in,
    take_quiz,
)
from fakes import NEW_YORK, FakeAlpaca
from fastapi.testclient import TestClient
from osprey_strategies import stock_mix as sm
from sqlalchemy import select

from osprey_api import realmoney, scheduler, stockmix, stocks
from osprey_api.alpaca import LIVE_URL, PAPER_URL, AlpacaBroker, AlpacaLiveBroker, AlpacaOAuth, key_headers
from osprey_api.broker import BrokerError, Order
from osprey_api.clock import FixedClock
from osprey_api.config import Settings, _usd, from_env, get_settings, set_settings
from osprey_api.db import new_session
from osprey_api.errors import ApiError
from osprey_api.main import create_app
from osprey_api.models import RealMoneySwitch, StockOrder, StockRecurringBuy

OWNER_DID = "did:privy:owner-1"
OWNER_KEY = "privy:" + OWNER_DID
LIVE_KEY_ID, LIVE_SECRET = "AKLIVEKEYID00001", "LIVESECRETVALUE00001"  # stand-ins: must never show anywhere
ON = {"on": True, "confirm": "REAL MONEY"}
ADMIN = {"Authorization": f"Bearer {ADMIN_TOKEN}"}
FLAT = [600.0] * 20  # SPY's closes before a stock rule's look: a high of $600


def set_up(env: Env, **changes: Any) -> FakeAlpaca:
    """The server's real-money config, as from .env (`changes` override it), and the owner's live account (a fake
    with $1,000 of cash)."""
    live = FakeAlpaca(cash="1000")
    live.name = "Alpaca"
    live.now = env.alpaca.now
    config = {"alpaca_live_key_id": LIVE_KEY_ID, "alpaca_live_secret_key": LIVE_SECRET,
              "real_money_privy_did": OWNER_DID, "real_money_max_trade_usd": 100.0, "real_money_max_total_usd": 500.0}
    set_settings(dataclasses.replace(get_settings(), **{**config, **changes}))
    realmoney.set_live(live)
    return live


def change(**changes: Any) -> None:
    set_settings(dataclasses.replace(get_settings(), **changes))


def restart(env: Env, live: FakeAlpaca, **changes: Any) -> None:
    """The API starts again on the same database, as re-running the install does, with .env changed by `changes`."""
    create_app(dataclasses.replace(get_settings(), **changes), env.clock, env.feed, env.privy.jwks,
               stock_market=env.alpaca, stock_broker=env.alpaca, oauth=env.oauth, live_broker=live)
    env.prices.refresh_quotes(env.clock.now())


@pytest.fixture
def owner(env: Env) -> TestClient:
    """The owner, signed in with Privy, with Standard access (single stocks)."""
    c = TestClient(env.app, base_url="http://localhost:8000",  # the port forward: real money only there
                   headers={"Authorization": f"Bearer {env.privy.token(OWNER_DID)}"})
    take_quiz(c, QUIZ_EXPERIENCED)
    return c


@pytest.fixture
def live(env: Env, owner: TestClient) -> FakeAlpaca:
    return set_up(env)


def at(env: Env, live: FakeAlpaca, day: int, hour: int, minute: int = 0, month: int = 12) -> datetime:
    """Moves the test clock to a New York time (2026); both markets keep New York hours by it."""
    env.alpaca.now = live.now = env.clock.now
    t = datetime(2026, month, day, hour, minute, tzinfo=NEW_YORK).astimezone(UTC)
    env.clock.set(t)
    env.prices.refresh_quotes(t)
    return t


def turn_on(c: TestClient) -> dict[str, Any]:
    r = c.post("/api/stocks/real-money", json=ON)
    assert r.status_code == 200, r.text
    out: dict[str, Any] = r.json()
    return out


def status(c: TestClient) -> dict[str, Any]:
    out: dict[str, Any] = c.get("/api/stocks/real-money").json()
    return out


def order(c: TestClient, symbol: str = "SPY", usd: float = 50, side: str = "buy", **kw: Any) -> httpx.Response:
    return c.post("/api/stocks/orders", json={"symbol": symbol, "side": side, "usd": usd, **kw})


def error(r: httpx.Response) -> tuple[str, str]:
    e = r.json()["error"]
    return e["code"], e["message"]


def activity(c: TestClient) -> list[dict[str, Any]]:
    return c.get("/api/activity").json()  # type: ignore[no-any-return]


def waiting(c: TestClient) -> list[dict[str, Any]]:
    return c.get("/api/stocks/rebalances", params={"status": "waiting"}).json()["rebalances"]  # type: ignore[no-any-return]


def ok(r: httpx.Response) -> dict[str, Any]:
    assert r.status_code == 200, r.text
    out: dict[str, Any] = r.json()
    return out


@pytest.fixture
def steady_v2(monkeypatch: pytest.MonkeyPatch) -> None:
    """Steady mix with the fixed shares the stock mix tests use: 35% SPY, 15% VXUS, 40% BND, 10% BIL."""
    mixes = tuple(dataclasses.replace(m, version=2, band_points=0, placeholder=True,
                                      holdings=(("SPY", 35), ("VXUS", 15), ("BND", 40), ("BIL", 10)))
                  if m.slug == "stocks-steady" else m for m in sm.STOCK_MIXES)
    monkeypatch.setattr(sm, "STOCK_MIXES", mixes)
    monkeypatch.setattr(sm, "_BY_SLUG", {m.slug: m for m in mixes})


# --- the server's config and the allowlist ---

def test_off_unless_the_server_is_set_up(env: Env, owner: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    assert status(owner) == {"available": False}
    r = owner.post("/api/stocks/real-money", json=ON)
    assert r.status_code == 404 and error(r) == ("not_found", "We couldn't find that.")
    missing: list[dict[str, Any]] = [
        {"alpaca_live_key_id": ""}, {"alpaca_live_secret_key": ""}, {"real_money_privy_did": ""},
        {"real_money_privy_did": "owner-1"}, {"real_money_privy_did": "did:privy:"},
        {"real_money_max_trade_usd": 0.0}, {"real_money_max_total_usd": 0.0}]
    for gone in missing:
        set_up(env, **gone)
        assert status(owner) == {"available": False}, gone
    set_up(env)
    assert status(owner)["available"] is True
    realmoney.set_live(None)  # no live broker made
    assert status(owner) == {"available": False}
    set_up(env)
    stocks.set_stocks(stocks.StockService(None, None))  # stocks off (no paper key, no price feed)
    assert status(owner) == {"available": False}

    # .env: the names, the defaults, and a cap that isn't a number above 0 keeps real money off
    for name, value in (("ALPACA_LIVE_KEY_ID", LIVE_KEY_ID), ("ALPACA_LIVE_SECRET_KEY", LIVE_SECRET),
                        ("REAL_MONEY_PRIVY_DID", f" {OWNER_DID} ")):
        monkeypatch.setenv(name, value)
    s = from_env()
    assert (s.alpaca_live_key_id, s.alpaca_live_secret_key, s.real_money_privy_did) == (
        LIVE_KEY_ID, LIVE_SECRET, OWNER_DID)
    assert (s.real_money_max_trade_usd, s.real_money_max_total_usd) == (100, 500)
    assert LIVE_KEY_ID not in repr(s) and LIVE_SECRET not in repr(s)
    monkeypatch.setenv("REAL_MONEY_MAX_TRADE_USD", "25")
    monkeypatch.setenv("REAL_MONEY_MAX_TOTAL_USD", "lots")
    s = from_env()
    assert (s.real_money_max_trade_usd, s.real_money_max_total_usd) == (25, 0)
    assert [_usd(t, 100.0) for t in (None, " ", "250", "0", "-5", "inf", "nan", "$100")] == [
        100, 100, 250, 0, 0, 0, 0, 0]


def test_only_the_owner_ever_reaches_real_money(env: Env, owner: TestClient, live: FakeAlpaca) -> None:
    device = env.device_client()
    device_key = f"device:{device.headers['X-Device-Id']}"
    others = [device, env.privy_client("did:privy:someone-else"), env.privy_client(OWNER_DID + "x")]
    for c in others:
        assert status(c) == {"available": False}
        r = c.post("/api/stocks/real-money", json=ON)
        assert r.status_code == 404 and error(r)[0] == "not_found"
        assert c.post("/api/stocks/real-money", json={"on": False}).status_code == 404
    save_fixture("real-money-unavailable", status(device))
    assert realmoney.allowed(OWNER_KEY)
    for key in ("device:" + OWNER_DID, OWNER_DID, device_key, "privy:did:privy:someone-else", OWNER_KEY + "x"):
        assert not realmoney.allowed(key), key

    assert ok(order(device, usd=20))["owner"] == "osprey"
    assert ok(order(device, "VOO", 20, realMoney=True))["owner"] == "osprey"  # the flag is ignored: no hint, no real

    # A switch row of their own changes nothing: every lookup checks the allowlist
    with env.session() as s:
        for key in (device_key, "privy:did:privy:someone-else"):
            s.add(RealMoneySwitch(user_key=key, is_on=True, changed_at=env.clock.now()))
        s.commit()
        for key in (device_key, "privy:did:privy:someone-else"):
            assert not realmoney.is_on(s, key)
            assert stocks.broker_for(s, key) == ("osprey", env.alpaca)
            with pytest.raises(ApiError) as e:
                stocks.broker_at(s, "real", key)
            assert (e.value.status, e.value.code) == (403, "real_money_not_allowed")
            with pytest.raises(realmoney.Refused):
                stocks.send(s, key, "real", live, "SPY", "buy", 1000, None, env.clock.now())
    assert live.placed == [] and len(env.alpaca.placed) == 2

    assert status(owner) == {"available": True, "on": False, "account": True, "maxTradeUsd": 100,
                             "maxTotalUsd": 500, "limitTradeUsd": 100, "limitTotalUsd": 500, "usedUsd": None}


# --- the switch ---

def test_turning_on_needs_the_words_and_a_working_key(env: Env, owner: TestClient, live: FakeAlpaca) -> None:
    r = owner.post("/api/stocks/real-money", json={"on": True})
    assert r.status_code == 400 and error(r) == ("real_money_confirm", "Type REAL MONEY to turn on real money.")
    assert error(owner.post("/api/stocks/real-money", json={"on": True, "confirm": "real money"}))[0] == (
        "real_money_confirm")
    live.down = True  # the key can't read its account
    r = owner.post("/api/stocks/real-money", json=ON)
    assert r.status_code == 503 and error(r)[0] == "broker_unavailable"
    assert status(owner)["on"] is False
    live.down = False

    on = turn_on(owner)
    assert on == {"available": True, "on": True, "account": True, "maxTradeUsd": 100, "maxTotalUsd": 500,
                  "limitTradeUsd": 100, "limitTotalUsd": 500, "usedUsd": 0}
    save_fixture("real-money", on)
    e = activity(owner)[0]
    assert (e["kind"], e["title"]) == ("real_money", "Turned on real money for stocks")
    assert e["detail"] == ("New stock orders, mixes, rules and recurring buys use your real-money account at Alpaca, "
                           "capped at $100 a trade and $500 in stocks.")
    n = len(activity(owner))
    assert turn_on(owner) == on and len(activity(owner)) == n  # again: nothing changes

    acc = owner.get("/api/stocks/account").json()
    assert (acc["owner"], acc["ownerName"], acc["broker"], acc["cash"]) == (
        "real", "Your real-money account", "Alpaca", 1000)
    save_fixture("stock-account-real", acc)


# --- hand orders and the caps ---

def test_hand_orders_use_real_money_within_the_caps(env: Env, owner: TestClient, live: FakeAlpaca) -> None:
    live.held["AAPL"], live.cost["AAPL"] = Decimal(2), Decimal(380)  # bought outside Osprey: $400 now
    turn_on(owner)
    r = order(owner)
    assert r.status_code == 409 and error(r) == (
        "real_money_changed", "Real money for stocks is on now, so nothing was done. Check and try again.")
    o = ok(order(owner, usd=50, realMoney=True))
    assert (o["owner"], o["status"]) == ("real", "filled")
    assert [p[1:] for p in live.placed] == [("SPY", "buy", Decimal("50"), None)] and env.alpaca.placed == []
    stock = [e for e in activity(owner) if e["kind"].startswith("stock_")]
    assert [e["detail"] for e in stock] == [
        "0.083333 SPY at $600.00, in your real-money account at Alpaca.",
        "A market order to Alpaca (Your real-money account). It fills at the market price."]
    assert status(owner)["usedUsd"] == 450  # $400 of AAPL and $50 of SPY

    r = order(owner, usd=150, realMoney=True)
    assert r.status_code == 400 and error(r) == ("real_money_cap", "Real money is capped at $100 a trade.")
    e = activity(owner)[0]
    assert (e["kind"], e["title"], e["detail"]) == (
        "blocked", "Not traded: buy $150.00 of SPY", "Real money is capped at $100 a trade.")
    assert error(order(owner, usd=62, realMoney=True)) == (
        "real_money_cap", "Real money is capped at $500 in stocks: this buy would take it to $512.")
    assert len(live.placed) == 1  # never sent
    rows = owner.get("/api/stocks/orders").json()
    assert sorted((x["usd"], x["status"], x["owner"]) for x in rows) == [
        (50, "filled", "real"), (62, "rejected", "real"), (150, "rejected", "real")]

    live.is_open = False  # buys wait: an open buy counts toward the total
    assert ok(order(owner, usd=40, realMoney=True))["status"] == "accepted"
    assert status(owner)["usedUsd"] == 490
    assert error(order(owner, usd=10.5, realMoney=True)) == (
        "real_money_cap", "Real money is capped at $500 in stocks: this buy would take it to $500.50.")
    sold = ok(order(owner, "AAPL", 300, side="sell", realMoney=True))  # sells are never capped
    assert sold["owner"] == "real" and live.placed[-1][1:3] == ("AAPL", "sell")

    live.open_market()  # orders already sent are followed in the real-money account
    rows = owner.get("/api/stocks/orders").json()
    assert {(x["usd"], x["status"]) for x in rows} >= {(300, "filled"), (40, "filled")}
    assert activity(owner)[0]["detail"].endswith("in your real-money account at Alpaca.")
    for e in activity(owner):
        if e["kind"].startswith("stock_") or e["kind"] in ("blocked", "real_money"):
            assert "paper" not in e["detail"] and "Demo" not in e["detail"] and "pretend" not in e["detail"], e

    # every other check still comes first: your own limit, the kill switch
    owner.put("/api/me/limits", json={"maxPerTradeUsd": 5, "maxPerDayUsd": None})
    assert error(order(owner, usd=6, realMoney=True))[0] == "over_trade_limit"
    owner.put("/api/me/limits", json={"maxPerTradeUsd": None, "maxPerDayUsd": None})
    env.client.post("/api/admin/kill-switch", headers=ADMIN, json={"on": True})
    assert error(order(owner, usd=5, realMoney=True))[0] == "kill_switch"


def test_real_stocks_are_refused_from_outside_the_port_forward(env: Env, owner: TestClient, live: FakeAlpaca) -> None:
    outside = {"Cf-Ray": "8f00-LHR", "Cf-Connecting-Ip": "203.0.113.7"}  # through the Cloudflare tunnel
    r = owner.post("/api/stocks/real-money", json=ON, headers=outside)
    assert r.status_code == 403 and error(r)[0] == "real_money_local_only"
    turn_on(owner)
    r = owner.post(
        "/api/stocks/orders", json={"symbol": "SPY", "side": "buy", "usd": 50, "realMoney": True}, headers=outside)
    assert r.status_code == 403 and error(r)[0] == "real_money_local_only" and live.placed == []
    assert owner.get("/api/stocks/real-money", headers=outside).status_code == 200  # reading is fine
    assert ok(order(owner, usd=50, realMoney=True))["owner"] == "real"  # the port forward still works
    off = owner.post("/api/stocks/real-money", json={"on": False}, headers=outside)  # a safety step: from anywhere
    assert off.status_code == 200 and off.json()["on"] is False


def test_owner_real_money_anywhere_lets_the_owner_in_through_the_public_address(env: Env, owner: TestClient,
                                                                                 live: FakeAlpaca) -> None:
    """OWNER_REAL_MONEY_ANYWHERE=1 (owner, 2026-12-24): the owner's real money works through the tunnel too, still
    within the caps; a stranger's login still never reaches it."""
    change(owner_real_money_anywhere=True)
    outside = {"Cf-Ray": "8f00-LHR", "Cf-Connecting-Ip": "203.0.113.7"}
    assert owner.post("/api/stocks/real-money", json=ON, headers=outside).status_code == 200
    r = owner.post(
        "/api/stocks/orders", json={"symbol": "SPY", "side": "buy", "usd": 50, "realMoney": True}, headers=outside)
    assert r.status_code == 200 and r.json()["owner"] == "real" and len(live.placed) == 1
    too_big = owner.post(
        "/api/stocks/orders", json={"symbol": "SPY", "side": "buy", "usd": 101, "realMoney": True}, headers=outside)
    assert too_big.status_code == 400 and len(live.placed) == 1  # the caps still hold


def test_a_real_buy_that_may_have_been_placed_counts_and_says_so(env: Env, owner: TestClient, live: FakeAlpaca,
                                                                 monkeypatch: pytest.MonkeyPatch) -> None:
    """A lost answer or a server error (5xx): the order may be at Alpaca, so it stays "unknown" (matched back later),
    counts toward the total, and the owner is told to check before trying again (never "try again")."""
    unsure = ("real_money_unsure", "We couldn't tell if Alpaca got this order. Check your orders before trying again.")
    turn_on(owner)
    live.is_open = False  # buys wait for the open
    live.error_after_accept = 504  # Alpaca took it, then answered a server error
    assert error(order(owner, usd=100, realMoney=True)) == unsure
    live.error_after_accept = None
    with env.session() as s:
        assert [(o.status, o.usd_cents) for o in s.scalars(select(StockOrder))] == [("unknown", 10000)]
    assert status(owner)["usedUsd"] == 100  # Alpaca lists it: counted once
    live.lose_answer = True
    assert error(order(owner, usd=100, realMoney=True)) == unsure
    live.lose_answer = False

    def never_got_it(*args: Any, **kwargs: Any) -> Any:
        raise BrokerError(502, "Alpaca said no to that.")

    monkeypatch.setattr(live, "place_order", never_got_it)
    assert error(order(owner, usd=100, realMoney=True)) == unsure
    monkeypatch.undo()
    assert status(owner)["usedUsd"] == 300  # Alpaca doesn't list the last one, but it may have been placed
    ok(order(owner, usd=100, realMoney=True))
    ok(order(owner, usd=100, realMoney=True))
    assert error(order(owner, usd=1, realMoney=True)) == (
        "real_money_cap", "Real money is capped at $500 in stocks: this buy would take it to $501.")
    assert len(live.placed) == 4

    def cant_read() -> list[Order]:
        raise BrokerError(0, "Alpaca can't be reached right now. Try again in a minute.")

    monkeypatch.setattr(live, "open_buys", cant_read)  # the caps can't be checked: nothing is recorded or sent
    assert error(order(owner, usd=1, realMoney=True)) == (
        "broker_said_no", "Alpaca can't be reached right now. Try again in a minute.")
    monkeypatch.undo()
    live.open_market()
    env.advance(minutes=6)  # matched back by its id, or marked failed: Alpaca never got it
    rows = owner.get("/api/stocks/orders").json()
    assert sorted(x["status"] for x in rows) == ["failed", "filled", "filled", "filled", "filled", "rejected"]
    assert status(owner)["usedUsd"] == 400


def test_a_demo_order_that_may_have_been_placed_says_so_too(env: Env) -> None:
    """Demo (a paper account): Alpaca takes the order, then answers a server error. It may fill, so the answer is the
    same unsure one, in its own code (no real-money words), never "Alpaca said no"; the order fills later."""
    demo = env.device_client()
    take_quiz(demo, QUIZ_EXPERIENCED)
    env.alpaca.is_open = False  # it waits for the open
    env.alpaca.error_after_accept = 503
    assert error(order(demo)) == ("broker_unsure", "We couldn't tell if Alpaca got this order. Check your orders "
                                                   "before trying again.")
    env.alpaca.error_after_accept = None
    with env.session() as s:
        assert [(o.status, o.owner) for o in s.scalars(select(StockOrder))] == [("unknown", "osprey")]
    env.alpaca.open_market()
    env.advance(minutes=6)
    assert [(x["status"], x["usd"]) for x in demo.get("/api/stocks/orders").json()] == [("filled", 50)]
    assert not any(e["kind"] == "blocked" for e in activity(demo))  # never "not traded"


def test_open_buys_placed_outside_osprey_count_toward_the_total(env: Env, owner: TestClient,
                                                                 live: FakeAlpaca) -> None:
    live.orders["outside-1"] = Order("outside-1", "AAPL", "buy", "accepted", None, Decimal(2), Decimal(0), None,
                                     Decimal(200))  # a $400 limit buy placed in Alpaca's own app
    live.orders["outside-2"] = Order("outside-2", "MSFT", "buy", "partially_filled", None, Decimal("0.5"),
                                     Decimal("0.25"), Decimal(400))  # by shares: $100 left at the price now
    live.orders["outside-3"] = Order("outside-3", "VOO", "sell", "accepted", None, Decimal(1), Decimal(0), None)
    on = turn_on(owner)
    assert on["usedUsd"] == 500  # a sell isn't counted
    assert error(order(owner, usd=1, realMoney=True)) == (
        "real_money_cap", "Real money is capped at $500 in stocks: this buy would take it to $501.")
    del live.orders["outside-2"]
    live.is_open = False
    assert ok(order(owner, usd=50, realMoney=True))["status"] == "accepted"
    assert status(owner)["usedUsd"] == 450  # Osprey's own open buy, listed by Alpaca: counted once


def test_a_fill_between_the_caps_reads_is_never_missed(env: Env, owner: TestClient, live: FakeAlpaca,
                                                        monkeypatch: pytest.MonkeyPatch) -> None:
    turn_on(owner)
    live.is_open = False
    for _ in range(4):
        ok(order(owner, usd=100, realMoney=True))  # queued for the open
    open_buys = live.open_buys

    def then_fill() -> list[Order]:
        got = open_buys()
        live.open_market()  # the queued buys fill at the open
        with env.session() as s:
            stocks.sync_orders(s, env.clock.now())  # and the order job records them before positions are read
        return got

    monkeypatch.setattr(live, "open_buys", then_fill)
    assert error(order(owner, usd=100, realMoney=True)) == (  # counted twice (safe), never zero times
        "real_money_cap", "Real money is capped at $500 in stocks: this buy would take it to $900.")
    assert len(live.placed) == 4


def test_paper_and_real_never_cross(env: Env, owner: TestClient, live: FakeAlpaca) -> None:
    now = env.clock.now()
    with env.session() as s:
        assert stocks.broker_for(s, OWNER_KEY) == ("osprey", env.alpaca)  # off: paper
        with pytest.raises(ApiError) as e:
            stocks.broker_at(s, "real", OWNER_KEY)  # a real run never falls back to paper
        assert (e.value.status, e.value.code, e.value.message) == (
            503, "real_money_off", "Real money for stocks is off.")
    turn_on(owner)
    with env.session() as s:
        assert stocks.broker_for(s, OWNER_KEY) == ("real", live)
        assert stocks.broker_at(s, "osprey", OWNER_KEY) is env.alpaca  # a paper run stays on paper
        with pytest.raises(ApiError) as e:
            stocks.broker_at(s, "own", OWNER_KEY)  # no paper connection: 503, never the live account
        assert e.value.code == "broker_signin"
        for owner_value, broker in (("osprey", live), ("own", live), ("real", env.alpaca)):
            with pytest.raises(realmoney.Refused):
                stocks.send(s, OWNER_KEY, owner_value, broker, "SPY", "buy", 1000, None, now)
        assert s.scalars(select(StockOrder)).all() == []  # nothing recorded, nothing sent
    assert live.placed == [] and env.alpaca.placed == []
    assert stocks.cache_key("real", OWNER_KEY) == "real:" + OWNER_KEY
    assert stocks.split_key("real:" + OWNER_KEY) == ("real", OWNER_KEY)
    assert stocks.split_key("own:device:abc") == ("own", "device:abc")
    assert stocks.split_key("osprey") == ("osprey", None)
    with pytest.raises(ValueError):
        stocks.cache_key("live", OWNER_KEY)

    ok(order(owner, usd=10, realMoney=True))
    with env.session() as s:
        sent = s.scalars(select(StockOrder)).one()
        assert sent.owner == "real" and stocks.broker_of(s, sent) is live

    change(real_money_privy_did="")  # the config is gone: it reads as off, and "real" can't trade
    assert status(owner) == {"available": False}
    with env.session() as s:
        assert stocks.broker_for(s, OWNER_KEY)[0] == "osprey"
        with pytest.raises(ApiError) as e:
            stocks.broker_at(s, "real", OWNER_KEY)
        assert (e.value.status, e.value.message) == (503, "Real money isn't set up on this server right now.")
        assert stocks.broker_of(s, s.scalars(select(StockOrder)).one()) is None
    assert error(order(owner, usd=10, realMoney=True)) == (
        "real_money_changed", "Real money for stocks is off now, so nothing was done. Check and try again.")
    assert ok(order(owner, usd=10))["owner"] == "osprey"
    assert len(live.placed) == 1 and len(env.alpaca.placed) == 1


def test_anyone_else_sending_real_money_gets_no_hint(env: Env, owner: TestClient, live: FakeAlpaca) -> None:
    """realMoney: true from anyone but the owner is ignored, as if it wasn't sent: no 409, no words about real money."""
    turn_on(owner)
    device = env.device_client()
    other = env.privy_client("did:privy:someone-else")
    take_quiz(other, QUIZ_EXPERIENCED)
    dip = {"template": "buy_the_dip", "symbols": ["SPY"], "params": {"stopLossPct": 10}, "allocationUsd": 400}
    for c, key in ((device, f"device:{device.headers['X-Device-Id']}"), (other, "privy:did:privy:someone-else")):
        answers = [
            c.post("/api/stocks/orders", json={"symbol": "VOO", "side": "buy", "usd": 20, "realMoney": True}),
            c.post("/api/stocks/recurring", json={"symbol": "VOO", "usd": 20, "every": "day", "realMoney": True}),
            c.post("/api/stocks/subscriptions", json={"mix": "stocks-steady", "allocationUsd": 200,
                                                      "realMoney": True}),
            c.post("/api/stocks/rules", json={**dip, "testId": add_rule_test(env, key, dip), "realMoney": True})]
        for r in answers:
            assert r.status_code != 409 and "real_money" not in r.text and "eal money" not in r.text, r.text
            assert '"owner":"real"' not in r.text and "real-money" not in r.text, r.text
        assert (ok(answers[0])["owner"], ok(answers[1])["realMoney"]) == ("osprey", False)
    assert live.placed == []


def test_connecting_a_paper_account_while_real_money_is_on_says_so(env: Env, owner: TestClient,
                                                                    live: FakeAlpaca) -> None:
    turn_on(owner)
    assert sign_in(env, owner).status_code == 200
    e = activity(owner)[0]
    assert (e["kind"], e["detail"]) == ("broker_connected", "Used for your stock orders when real money is off.")
    assert owner.get("/api/stocks/account").json()["owner"] == "real"  # orders still go to real money
    owner.delete("/api/brokers/alpaca")
    e = activity(owner)[0]
    assert e["kind"] == "broker_disconnected" and "Nothing was sold." in e["detail"] and "Demo" not in e["detail"]
    assert owner.get("/api/stocks/account").json()["owner"] == "real"  # still real money


def test_the_owners_switch_is_ignored_for_a_device_user_with_the_dids_text(env: Env, live: FakeAlpaca) -> None:
    """A device id is a UUID: even a header carrying the owner's DID never makes a real-money user."""
    c = TestClient(env.app, headers={"X-Device-Id": OWNER_DID})
    assert c.get("/api/stocks/real-money").status_code == 401


# --- stock mixes, rules and recurring buys ---

def test_a_stock_mix_on_real_money_and_both_caps_on_its_legs(env: Env, owner: TestClient, live: FakeAlpaca,
                                                            steady_v2: None) -> None:
    change(real_money_max_trade_usd=400.0, real_money_max_total_usd=1000.0)
    turn_on(owner)
    body = {"mix": "stocks-steady", "allocationUsd": 1000}
    assert error(owner.post("/api/stocks/subscriptions", json=body))[0] == "real_money_changed"
    run = ok(owner.post("/api/stocks/subscriptions", json={**body, "realMoney": True}))
    assert (run["owner"], run["ownerName"]) == ("real", "Your real-money account")
    change(real_money_max_trade_usd=360.0, real_money_max_total_usd=520.0)  # the caps went down in .env since
    at(env, live, 30, 10, 5, month=11)
    engine_round(env)
    rb = waiting(owner)[0]
    assert rb["owner"] == "real"
    assert owner.get("/api/inbox").json()[0]["title"] == "Steady mix wants to rebalance with real money"
    done = ok(owner.post(f"/api/stocks/rebalances/{rb['id']}/approve"))
    assert [(leg["symbol"], leg["usd"], leg["status"]) for leg in done["legs"]] == [
        ("SPY", 350, "filled"), ("VXUS", 150, "filled"), ("BND", 400, "rejected"), ("BIL", 100, "rejected")]
    blocked = {e["title"]: e["detail"] for e in activity(owner) if e["kind"] == "blocked"}
    assert blocked["Not traded: buy $400.00 of BND"].startswith("Real money is capped at $360 a trade.")
    assert blocked["Not traded: buy $100.00 of BIL"].startswith(
        "Real money is capped at $520 in stocks: this buy would take it to $600.")
    assert [p[1] for p in live.placed] == ["SPY", "VXUS"] and env.alpaca.placed == []
    again = engine_round(env)  # refused legs are recorded, never sent blindly again
    assert again["work"] == [] and len(live.placed) == 2


def test_a_stock_rule_on_real_money_and_its_sale_is_never_capped(env: Env, owner: TestClient,
                                                                 live: FakeAlpaca) -> None:
    env.alpaca.now = live.now = env.clock.now  # New York hours: made before the open, it looks at today's close
    turn_on(owner)
    dip = {"template": "buy_the_dip", "symbols": ["SPY"], "params": {"stopLossPct": 10}, "allocationUsd": 400}
    body = {**dip, "testId": add_rule_test(env, OWNER_KEY, dip)}
    assert error(owner.post("/api/stocks/rules", json=body))[0] == "real_money_changed"
    rule = ok(owner.post("/api/stocks/rules", json={**body, "realMoney": True}))
    assert (rule["owner"], rule["ownerName"]) == ("real", "Your real-money account")

    def price(usd: str) -> None:
        env.alpaca.prices["SPY"] = live.prices["SPY"] = Decimal(usd)
        stocks.get_stocks()._quotes.pop("SPY", None)

    at(env, live, 30, 10, 5, month=11)
    price("560")
    rule_round(env, {"SPY": FLAT + [560]})
    rb = waiting(owner)[0]
    assert rb["owner"] == "real" and [(leg["side"], leg["usd"]) for leg in rb["legs"]] == [("buy", 100)]
    assert [leg["status"] for leg in ok(owner.post(f"/api/stocks/rebalances/{rb['id']}/approve"))["legs"]] == [
        "filled"]
    change(real_money_max_trade_usd=50.0)  # the stop-loss sale is over the cap a trade: sells are never capped
    at(env, live, 1, 10)
    price("500")
    rule_round(env, {"SPY": FLAT + [560, 500]})
    rb = waiting(owner)[0]
    done = ok(owner.post(f"/api/stocks/rebalances/{rb['id']}/approve"))
    assert [(leg["side"], leg["status"]) for leg in done["legs"]] == [("sell", "filled")]
    assert [(p[1], p[2]) for p in live.placed] == [("SPY", "buy"), ("SPY", "sell")] and env.alpaca.placed == []


def test_recurring_buys_keep_their_account_and_the_caps(env: Env, owner: TestClient, live: FakeAlpaca) -> None:
    ok(owner.post("/api/permission/grant", json={}))
    make = {"every": "day", "mode": "auto"}
    paper = ok(owner.post("/api/stocks/recurring", json={"symbol": "SPY", "usd": 50, **make}))
    assert paper["realMoney"] is False
    turn_on(owner)
    r = owner.post("/api/stocks/recurring", json={"symbol": "VOO", "usd": 60, **make})
    assert r.status_code == 409 and error(r)[0] == "real_money_changed"
    real = ok(owner.post("/api/stocks/recurring", json={"symbol": "VOO", "usd": 60, "realMoney": True, **make}))
    r = owner.post("/api/stocks/recurring", json={"symbol": "BND", "usd": 150, "realMoney": True, **make})
    assert r.status_code == 400 and error(r) == ("real_money_cap", "Real money is capped at $100 a trade.")
    big = ok(owner.post("/api/stocks/recurring", json={"symbol": "BND", "usd": 90, "realMoney": True, **make}))
    assert real["realMoney"] is True and big["realMoney"] is True
    assert error(owner.patch(f"/api/stocks/recurring/{big['id']}", json={"usd": 250}))[0] == "real_money_cap"
    assert ok(owner.patch(f"/api/stocks/recurring/{paper['id']}", json={"usd": 250}))["usd"] == 250  # paper: no cap
    ok(owner.patch(f"/api/stocks/recurring/{paper['id']}", json={"usd": 50}))
    change(real_money_max_trade_usd=80.0)  # the cap went down in .env after it was saved
    assert ok(owner.patch(f"/api/stocks/recurring/{big['id']}", json={"status": "paused"}))["status"] == "paused"
    assert error(owner.patch(f"/api/stocks/recurring/{big['id']}", json={"status": "active"}))[0] == (
        "real_money_cap")
    with env.session() as s:  # back on, as it was before the cap went down
        s.get(StockRecurringBuy, big["id"]).status = "active"  # type: ignore[union-attr]
        s.commit()

    at(env, live, 30, 9, 40, month=11)
    scheduler.run_job("stock_recurring_buys", env.clock.now())
    assert [p[1] for p in env.alpaca.placed] == ["SPY"]  # set up before real money: still paper
    assert [p[1] for p in live.placed] == ["VOO"]
    titles = {e["title"]: e["detail"] for e in activity(owner)}
    assert titles["Recurring buy not made: $90.00 of BND"] == "Real money is capped at $80 a trade."
    assert titles["Recurring buy set up: $60.00 of VOO every trading day"].endswith("With real money.")
    assert titles["Recurring buy set up: $50.00 of SPY every trading day"].endswith("Auto-trade.")

    owner.post("/api/stocks/real-money", json={"on": False})
    left = owner.get("/api/stocks/recurring").json()
    assert [(x["symbol"], x["realMoney"]) for x in left] == [("SPY", False)]  # the real-money ones stopped
    assert "Recurring buy stopped: $60.00 of VOO every trading day" in {e["title"] for e in activity(owner)}


def test_an_approve_refused_by_a_cap_stops_waiting(env: Env, owner: TestClient, live: FakeAlpaca) -> None:
    turn_on(owner)
    rec = ok(owner.post("/api/stocks/recurring", json={"symbol": "BND", "usd": 90, "every": "day",
                                                       "realMoney": True}))
    at(env, live, 30, 9, 40, month=11)
    scheduler.run_job("stock_recurring_buys", env.clock.now())
    assert owner.get("/api/inbox").json()[0]["title"] == "Waiting for your OK: buy $90.00 of BND with real money"
    change(real_money_max_trade_usd=50.0)  # the cap went down in .env
    r = owner.post(f"/api/stocks/recurring/{rec['id']}/approve")
    assert r.status_code == 400 and error(r) == ("real_money_cap", "Real money is capped at $50 a trade.")
    m = owner.get("/api/inbox").json()[0]
    assert (m["title"], m["read"]) == ("This trade couldn't be made", True)
    assert error(owner.post(f"/api/stocks/recurring/{rec['id']}/approve"))[0] == "nothing_waiting"
    assert live.placed == []

    change(real_money_max_trade_usd=100.0)
    at(env, live, 1, 9, 40)
    scheduler.run_job("stock_recurring_buys", env.clock.now())
    live.lose_answer = True  # it may have been placed: not "couldn't be made"
    assert error(owner.post(f"/api/stocks/recurring/{rec['id']}/approve"))[0] == "real_money_unsure"
    m = owner.get("/api/inbox").json()[0]
    assert (m["title"], m["read"]) == ("You approved this trade", True)
    assert len(live.placed) == 1


def test_a_real_auto_recurring_buy_whose_answer_was_lost_says_it_was_sent(env: Env, owner: TestClient,
                                                                         live: FakeAlpaca) -> None:
    """It may have been placed: never "not made". The order sync writes how it ended."""
    ok(owner.post("/api/permission/grant", json={}))
    turn_on(owner)
    ok(owner.post("/api/stocks/recurring", json={"symbol": "VOO", "usd": 60, "every": "day", "mode": "auto",
                                                 "realMoney": True}))
    at(env, live, 30, 9, 40, month=11)
    live.lose_answer = True  # Alpaca took it and it filled, but the answer was lost
    scheduler.run_job("stock_recurring_buys", env.clock.now())
    live.lose_answer = False
    assert [p[1] for p in live.placed] == ["VOO"]
    title = "Recurring buy sent, answer lost: $60.00 of VOO"
    body = ("We couldn't tell if Alpaca got this order. Osprey checks it with Alpaca and writes what happened in "
            "Activity. Look at your orders before buying by hand.")
    m = owner.get("/api/inbox").json()[0]
    assert (m["kind"], m["title"], m["body"], m["read"]) == ("stock_order", title, body, False)
    entries = activity(owner)
    assert (entries[0]["kind"], entries[0]["title"], entries[0]["detail"]) == ("stock_order", title, body)
    assert not any(e["kind"] == "blocked" or e["title"].startswith("Recurring buy not made") for e in entries)
    env.advance(minutes=6)
    assert [(x["status"], x["usd"], x["owner"]) for x in owner.get("/api/stocks/orders").json()] == [
        ("filled", 60, "real")]


def test_a_real_mix_starts_only_within_the_caps(env: Env, owner: TestClient, live: FakeAlpaca, steady_v2: None,
                                                monkeypatch: pytest.MonkeyPatch) -> None:
    """A mix over a cap would have every buy refused at send and its cash kept: it doesn't start. Its money counts
    against the total with what the live account holds and what the other real-money runs keep; its first buy of its
    largest holding (Steady: 40% BND) against the cap a trade. Caps: $100 a trade, $500 in stocks."""
    turn_on(owner)

    def start(usd: float) -> httpx.Response:
        return owner.post("/api/stocks/subscriptions", json={"mix": "stocks-steady", "allocationUsd": usd,
                                                             "realMoney": True})

    assert error(start(900)) == ("real_money_cap", "Real money is capped at $100 a trade: this mix's biggest buy "
                                                   "would be $360.")
    change(real_money_max_trade_usd=400.0)
    assert error(start(900)) == ("real_money_cap", "Real money is capped at $500 in stocks: this mix would take it "
                                                   "to $900.")
    live.is_open = False
    ok(order(owner, usd=100, realMoney=True))  # waits for the open: an open buy, which counts
    assert error(start(450)) == ("real_money_cap", "Real money is capped at $500 in stocks: this mix would take it "
                                                   "to $550.")

    def cant_read() -> list[Order]:
        raise BrokerError(0, "Alpaca can't be reached right now. Try again in a minute.")

    with monkeypatch.context() as m:  # what is used can't be read: it doesn't start
        m.setattr(live, "open_buys", cant_read)
        r = start(100)
    assert r.status_code == 503 and error(r) == ("broker_unavailable", "Alpaca can't be reached right now. Try "
                                                                       "again in a minute.")
    run = ok(start(400))
    assert (run["owner"], run["allocationUsd"]) == ("real", 400)
    buy = {"template": "buy_at_price", "symbols": ["SPY"], "params": {"usd": 50, "price": 500, "stopLossPct": 10},
           "allocationUsd": 100}  # the mix keeps $400 it hasn't spent yet: $100 + $400 + $100
    r = owner.post("/api/stocks/rules", json={**buy, "testId": add_rule_test(env, OWNER_KEY, buy), "realMoney": True})
    assert error(r) == ("real_money_cap", "Real money is capped at $500 in stocks: this rule would take it to $600.")
    assert [x["id"] for x in owner.get("/api/stocks/subscriptions").json()["subscriptions"]] == [run["id"]]
    assert owner.get("/api/stocks/rules").json()["rules"] == []
    assert [p[1] for p in live.placed] == ["SPY"]


def test_a_real_rule_that_buys_starts_only_within_the_cap_a_trade_and_always_resumes(env: Env, owner: TestClient,
                                                                                    live: FakeAlpaca) -> None:
    """Its amount a buy (Buy the dip: Each buy % of its money) within the cap a trade at start. A rule that only
    sells is never capped. A paused rule always resumes, even when the cap went down in .env meanwhile: its
    stop-loss must keep protecting what it holds (its buys over the cap are refused at send)."""
    env.alpaca.now = live.now = env.clock.now
    turn_on(owner)

    def make(rule: dict[str, Any]) -> httpx.Response:
        body = {**rule, "testId": add_rule_test(env, OWNER_KEY, rule), "realMoney": True}
        return owner.post("/api/stocks/rules", json=body)

    dip = {"template": "buy_the_dip", "symbols": ["SPY"], "params": {"stopLossPct": 10, "buyPctOfCash": 50},
           "allocationUsd": 400}
    assert error(make(dip)) == ("real_money_cap", "Real money is capped at $100 a trade: this rule's biggest buy "
                                                  "would be $200.")
    drop = {"template": "price_drop", "symbols": ["SPY"], "params": {"usd": 150, "stopLossPct": 10},
            "allocationUsd": 300}
    assert error(make(drop)) == ("real_money_cap", "Real money is capped at $100 a trade: this rule's biggest buy "
                                                   "would be $150.")
    buy = {"template": "buy_at_price", "symbols": ["SPY"], "params": {"usd": 80, "price": 500, "stopLossPct": 10},
           "allocationUsd": 100}
    rule = ok(make(buy))
    assert rule["owner"] == "real"
    change(real_money_max_trade_usd=1.0)
    sells = ok(make({"template": "take_profit", "symbols": ["SPY"], "params": {"risePct": 20, "sellPct": 50}}))
    assert sells["owner"] == "real"  # it never buys: no cap

    change(real_money_max_trade_usd=100.0)
    path = f"/api/stocks/rules/{rule['id']}"
    assert ok(owner.patch(path, json={"paused": True}))["status"] == "paused"
    change(real_money_max_trade_usd=50.0)  # the cap went down in .env while it was paused
    assert ok(owner.patch(path, json={"paused": False}))["status"] == "active"


def test_taking_the_config_away_turns_real_money_off_for_good(env: Env, owner: TestClient, live: FakeAlpaca,
                                                               steady_v2: None) -> None:
    ok(owner.post("/api/permission/grant", json={}))
    turn_on(owner)
    run = ok(owner.post("/api/stocks/subscriptions", json={"mix": "stocks-steady", "allocationUsd": 200,
                                                           "realMoney": True}))
    for symbol, mode in (("VOO", "auto"), ("SPY", "approve")):
        ok(owner.post("/api/stocks/recurring", json={"symbol": symbol, "usd": 20, "every": "day", "mode": mode,
                                                     "realMoney": True}))
    at(env, live, 30, 9, 40, month=11)
    scheduler.run_job("stock_recurring_buys", env.clock.now())
    at(env, live, 30, 10, 5, month=11)
    engine_round(env)
    rb = waiting(owner)[0]
    assert [p[1] for p in live.placed] == ["VOO"]

    restart(env, live, real_money_privy_did="")  # the owner took the DID out of .env and re-ran the install
    assert status(owner) == {"available": False}
    with env.session() as s:
        assert not s.get(RealMoneySwitch, OWNER_KEY).is_on  # type: ignore[union-attr]
    mine = owner.get("/api/stocks/subscriptions").json()["subscriptions"]
    assert [(x["id"], x["status"], x["pausedReason"]) for x in mine] == [(run["id"], "stopped", "real_money_off")]
    skipped = owner.get("/api/stocks/rebalances", params={"status": "skipped"}).json()["rebalances"]
    assert [(x["id"], x["statusReason"]) for x in skipped] == [(rb["id"], "Cancelled when real money was turned off.")]
    assert owner.get("/api/stocks/recurring").json() == []
    assert not any(m["kind"] == "stock_recurring_waiting" and not m["read"] for m in owner.get("/api/inbox").json())
    titles = {e["title"]: e["detail"] for e in activity(owner)}
    assert titles["Turned off real money for stocks"].startswith(
        "Real money isn't set up on the server any more, so it was turned off.")
    assert titles["Stopped Steady mix"].startswith("Real money isn't set up on the server any more, so Steady mix")

    restart(env, live, real_money_privy_did=OWNER_DID, alpaca_live_key_id="AKLIVEKEYID00002")  # back, a new key
    assert status(owner) == {"available": True, "on": False, "account": True, "maxTradeUsd": 100,
                             "maxTotalUsd": 500, "limitTradeUsd": 100, "limitTotalUsd": 500, "usedUsd": None}
    at(env, live, 1, 9, 40)
    scheduler.run_job("stock_recurring_buys", env.clock.now())
    at(env, live, 1, 10, 5)
    engine_round(env)
    assert len(live.placed) == 1  # nothing runs on real money again by itself
    assert error(owner.post("/api/stocks/real-money", json={"on": True}))[0] == "real_money_confirm"
    assert ok(order(owner, usd=10))["owner"] == "osprey"
    turn_on(owner)
    assert ok(order(owner, usd=10, realMoney=True))["owner"] == "real"


def test_a_mistyped_cap_or_no_paper_key_turns_it_off_at_the_next_start(env: Env, owner: TestClient,
                                                                       live: FakeAlpaca) -> None:
    """Fail safe, as deploy/devbox/README.md says: not only removed keys or DID. Fixing .env doesn't turn it back on."""
    paper_key_gone = {"alpaca_key_id": "", "alpaca_secret_key": ""}
    for broken in ({"real_money_max_total_usd": 0.0}, paper_key_gone):
        turn_on(owner)
        ok(owner.post("/api/stocks/recurring", json={"symbol": "VOO", "usd": 20, "every": "day", "realMoney": True}))
        if broken is paper_key_gone:  # stocks are off: no price feed
            create_app(dataclasses.replace(get_settings(), **broken), env.clock, env.feed, env.privy.jwks,
                       oauth=env.oauth, live_broker=live)
        else:
            restart(env, live, **broken)
        with env.session() as s:
            assert not s.get(RealMoneySwitch, OWNER_KEY).is_on  # type: ignore[union-attr]
        restart(env, live, real_money_max_total_usd=500.0)  # fixed
        assert status(owner)["on"] is False
        assert owner.get("/api/stocks/recurring").json() == []  # its real-money recurring buy stopped for good
        assert activity(owner)[0]["detail"].startswith("Real money isn't set up on the server any more")


def test_turning_off_stops_real_runs_and_skips_their_approvals(env: Env, owner: TestClient, live: FakeAlpaca,
                                                               steady_v2: None) -> None:
    turn_on(owner)
    run = ok(owner.post("/api/stocks/subscriptions", json={"mix": "stocks-steady", "allocationUsd": 200,
                                                           "realMoney": True}))
    rec = ok(owner.post("/api/stocks/recurring", json={"symbol": "VOO", "usd": 20, "every": "day",
                                                       "realMoney": True}))
    at(env, live, 30, 9, 40, month=11)
    scheduler.run_job("stock_recurring_buys", env.clock.now())
    assert owner.get("/api/stocks/recurring").json()[0]["waiting"] is not None
    assert "with real money" in owner.get("/api/inbox").json()[0]["title"]
    at(env, live, 30, 10, 5, month=11)
    engine_round(env)
    rb = waiting(owner)[0]
    sold_before = len(live.placed)

    off = ok(owner.post("/api/stocks/real-money", json={"on": False}))
    assert off == {"available": True, "on": False, "account": True, "maxTradeUsd": 100, "maxTotalUsd": 500,
                   "limitTradeUsd": 100, "limitTotalUsd": 500, "usedUsd": None}
    mine = owner.get("/api/stocks/subscriptions").json()["subscriptions"]
    assert [(s["id"], s["status"], s["pausedReason"]) for s in mine] == [(run["id"], "stopped", "real_money_off")]
    skipped = owner.get("/api/stocks/rebalances", params={"status": "skipped"}).json()["rebalances"]
    assert [(x["id"], x["statusReason"]) for x in skipped] == [(rb["id"], "Cancelled when you turned off real money.")]
    assert error(owner.post(f"/api/stocks/rebalances/{rb['id']}/approve"))[0] == "already_skipped"
    assert owner.get("/api/stocks/recurring").json() == []
    assert owner.post(f"/api/stocks/recurring/{rec['id']}/approve").status_code == 404
    assert len(live.placed) == sold_before  # nothing was sold
    titles = {e["title"]: e["detail"] for e in activity(owner)}
    assert titles["Turned off real money for stocks"].startswith("Your real-money stock mixes, rules and recurring")
    assert titles["Stopped Steady mix"] == ("You turned off real money, so Steady mix stopped. Nothing was sold: its "
                                            "shares stay in your real-money account.")
    assert ok(order(owner, usd=10))["owner"] == "osprey"  # new orders use paper again
    with env.session() as s:
        with pytest.raises(ApiError):
            stocks.broker_at(s, "real", OWNER_KEY)  # a stopped run's account can't trade while it is off
    assert ok(owner.post("/api/stocks/real-money", json={"on": False})) == off  # again: nothing changes


# --- keys and the live address ---

def test_keys_never_leave_the_server(env: Env, owner: TestClient, live: FakeAlpaca, steady_v2: None,
                                     caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch) -> None:
    """Nor the owner's DID, which names the one account that trades real money (only /api/me, to the owner)."""
    caplog.set_level(logging.DEBUG)
    turn_on(owner)
    ok(order(owner, usd=20, realMoney=True))
    ok(owner.post("/api/stocks/subscriptions", json={"mix": "stocks-steady", "allocationUsd": 200, "realMoney": True}))

    def broken(*args: Any, **kwargs: Any) -> None:
        raise RuntimeError("a bug")

    monkeypatch.setattr(stockmix, "_reconcile", broken)
    scheduler.run_job("stock_mix_checks", env.clock.now())  # an unexpected error is logged without the account key
    assert "stock mix checks for a real stock account failed" in caplog.text
    live.refuse = "insufficient buying power"
    assert error(order(owner, usd=20, realMoney=True))[0] == "broker_said_no"
    paths = ("/api/stocks/real-money", "/api/stocks/account", "/api/activity", "/api/stocks/orders", "/api/inbox",
             "/api/health", "/api/stocks/subscriptions")
    answers = [owner.get(p).text for p in paths]
    answers.append(owner.post("/api/stocks/real-money", json={"on": False}).text)
    for text in [*answers, owner.get("/api/me").text, caplog.text, repr(get_settings())]:
        assert LIVE_KEY_ID not in text and LIVE_SECRET not in text
    for text in [*answers, caplog.text, repr(get_settings())]:
        assert OWNER_DID not in text, text


def test_the_live_adapter_sends_the_key_only_in_headers(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.path == "/v2/orders":
            return httpx.Response(200, json={"client_order_id": "id-1", "symbol": "SPY", "side": "buy",
                                             "status": "accepted", "notional": "20", "qty": None,
                                             "filled_qty": "0", "filled_avg_price": None})
        return httpx.Response(401, json={})

    headers = key_headers(LIVE_KEY_ID, LIVE_SECRET)
    broker = AlpacaLiveBroker(headers, httpx.Client(base_url=LIVE_URL, transport=httpx.MockTransport(handler),
                                                    headers=headers))
    assert broker.place_order("id-1", "SPY", "buy", notional=Decimal(20)).status == "accepted"
    assert seen[-1].url.host == "api.alpaca.markets" and seen[-1].headers["APCA-API-KEY-ID"] == LIVE_KEY_ID
    assert LIVE_SECRET not in str(seen[-1].url)
    with pytest.raises(BrokerError) as e:
        broker.account()
    assert LIVE_SECRET not in e.value.message and LIVE_KEY_ID not in e.value.message
    assert LIVE_SECRET not in caplog.text and LIVE_KEY_ID not in caplog.text


def test_the_paper_broker_cant_reach_the_live_address() -> None:
    h = key_headers("PKPAPER", "PAPERSECRET")
    assert AlpacaBroker(h).client.base_url.host == "paper-api.alpaca.markets"
    assert AlpacaOAuth("client", "secret", "http://localhost").broker("token").client.base_url.host == (
        "paper-api.alpaca.markets")
    for client in (httpx.Client(base_url=LIVE_URL), httpx.Client(base_url="https://api.alpaca.markets/v2"),
                   httpx.Client()):
        with pytest.raises(ValueError):
            AlpacaBroker(h, client)
    assert AlpacaLiveBroker(h).client.base_url.host == "api.alpaca.markets"
    with pytest.raises(ValueError):
        AlpacaLiveBroker(h, httpx.Client(base_url=PAPER_URL))
    assert not issubclass(AlpacaLiveBroker, AlpacaBroker) and not issubclass(AlpacaBroker, AlpacaLiveBroker)


def test_the_app_makes_the_live_broker_only_from_the_live_key(tmp_path: Path) -> None:
    privy = FakePrivy()
    s = Settings(database_url=f"sqlite:///{tmp_path / 'live.db'}", privy_app_id=APP_ID, run_scheduler=False,
                 alpaca_key_id="PKPAPER", alpaca_secret_key="PAPERSECRET")
    create_app(s, FixedClock(T0), FakeFeed(), privy.jwks)
    paper = stocks.get_stocks().osprey
    assert isinstance(paper, AlpacaBroker) and paper.client.base_url.host == "paper-api.alpaca.markets"
    with new_session() as db:
        assert realmoney.follower(db, OWNER_KEY) is None and not realmoney.configured()
    create_app(dataclasses.replace(s, alpaca_live_key_id=LIVE_KEY_ID, alpaca_live_secret_key=LIVE_SECRET,
                                   real_money_privy_did=OWNER_DID), FixedClock(T0), FakeFeed(), privy.jwks)
    with new_session() as db:
        live = realmoney.follower(db, OWNER_KEY)
        assert isinstance(live, AlpacaLiveBroker) and live.client.base_url.host == "api.alpaca.markets"
        assert isinstance(stocks.get_stocks().osprey, AlpacaBroker) and realmoney.follower(db, "device:x") is None
