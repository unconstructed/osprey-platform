"""A paper account beside the live one (osprey_api/pretend.py; owner, 2026-12-24: live first, paper as an option): its
own user, "paper:<did>", with nothing shared with real money but the login. Pretend money is off on people's own books
here, as on a server. No network."""

import dataclasses
from decimal import Decimal
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from conftest import QUIZ_EXPERIENCED, Env, take_quiz
from fastapi.testclient import TestClient
from sqlalchemy import select
from test_real_money_customers import ANN, BEN, ON, buy, connect_live, error, invite, live_of, ok

from osprey_api import pretend, realmoney
from osprey_api.config import get_settings, set_settings
from osprey_api.models import BrokerConnection, Subscription, User
from osprey_api.trading import controls

TUNNEL = {"Host": "app.example.com", "CF-Ray": "1"}
RECURRING = {"symbol": "SPY", "usd": 10, "every": "day", "mode": "approve"}


@pytest.fixture(autouse=True)
def off(env: Env) -> None:
    set_settings(dataclasses.replace(get_settings(), pretend_money=False))
    with env.session() as db:
        pretend.apply(db, env.clock.now())


def paper(env: Env, did: str = ANN) -> TestClient:
    c = env.privy_client(did)
    c.headers["X-Osprey-Book"] = "paper"
    return c


def connect_paper(env: Env, c: TestClient, code: str = "ann-paper") -> httpx.Response:
    url = ok(c.post("/api/brokers/alpaca/connect"))["url"]
    assert "env=paper" in url
    return env.client.get("/api/brokers/alpaca/callback",
                          params={"state": parse_qs(urlparse(url).query)["state"][0], "code": code})


def test_it_opens_with_its_own_paper_cash_and_trades_apart_from_the_live_side(env: Env) -> None:
    live, p = env.privy_client(ANN), paper(env)
    me = ok(p.get("/api/me"))
    assert (me["kind"], me["realMoney"]) == (
        "paper", {"allowed": False, "started": False, "cryptoStarted": False, "coinbase": False})
    assert ok(p.get("/api/account"))["free"]["cash"] == 10_000
    before = ok(live.get("/api/account"))
    ok(p.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 1000}))
    assert ok(p.get("/api/account"))["free"]["cash"] == 9_000
    assert ok(live.get("/api/account")) == before and live.get("/api/activity").json() == []
    assert [e["kind"] for e in p.get("/api/activity").json()][0] == "trade"

    ok(p.post("/api/me/pause"))
    assert ok(p.get("/api/me"))["pause"]["paused"] and not ok(live.get("/api/me"))["pause"]["paused"]
    assert ok(paper(env, BEN).get("/api/account"))["free"]["cash"] == 10_000  # each person their own

    assert ok(p.post("/api/account/reset"))["free"]["cash"] == 10_000
    assert error(live.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 50})) == (403, "pretend_money_off")
    assert error(p.post("/api/bank/card", json={"usd": 50})) == (403, "no_bank_here")


def test_add_cash_is_there_at_once_and_is_never_a_gain(env: Env) -> None:
    p, live = paper(env), env.privy_client(ANN)
    ok(p.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 1000}))
    before = ok(p.get("/api/account"))
    after = ok(p.post("/api/account/cash", json={"usd": 2500.5}))
    assert after["free"]["cash"] == before["free"]["cash"] + 2500.5
    assert after["totalValueUsd"] == pytest.approx(before["totalValueUsd"] + 2500.5)
    assert (after["pnlUsd"], after["dayChangeUsd"]) == (before["pnlUsd"], before["dayChangeUsd"])
    entry = p.get("/api/activity").json()[0]
    assert (entry["kind"], entry["title"], entry["detail"]) == ("cash_in", "Added $2,500.50", "Paper cash.")
    assert [(t["kind"], t["status"]) for t in ok(p.get("/api/bank"))["transfers"]] == [("paper", "completed")]

    for _ in range(50):
        ok(p.post("/api/account/cash", json={"usd": 1}))
    assert sum(t["usd"] for t in ok(p.get("/api/bank"))["transfers"]) == 2550.5  # every one, however many

    assert error(p.post("/api/account/cash", json={"usd": 0.5})) == (400, "too_small")
    assert error(p.post("/api/account/cash", json={"usd": 10_000_001})) == (400, "too_big")
    assert p.post("/api/account/cash", json={"usd": -5}).status_code == 422
    assert error(live.post("/api/account/cash", json={"usd": 50})) == (403, "pretend_money_off")  # a person's own book
    assert ok(p.post("/api/account/reset"))["free"]["cash"] == 10_000


def test_it_needs_a_login_and_works_through_the_public_address(env: Env) -> None:
    device = env.device_client()
    device.headers["X-Osprey-Book"] = "paper"
    assert error(device.get("/api/me")) == (401, "signed_out")
    p = paper(env)
    p.headers.update(TUNNEL)
    ok(p.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 50}))
    p.headers["X-Osprey-Book"] = "papers"
    assert error(p.get("/api/me")) == (400, "bad_book")


def test_its_stocks_run_in_your_own_alpaca_paper_account_never_osprey_s(env: Env) -> None:
    invite(ANN)
    live, p = env.privy_client(ANN), paper(env)
    take_quiz(p, QUIZ_EXPERIENCED)
    needed = (403, "paper_account_needed")
    assert error(p.get("/api/stocks/account")) == needed and error(buy(p, 10)) == needed
    assert error(p.post("/api/stocks/recurring", json=RECURRING)) == needed
    assert error(live.post("/api/brokers/alpaca/connect")) == (403, "real_money_needed")  # paper only on the paper side

    assert connect_paper(env, p).status_code == 200
    assert ok(p.get("/api/stocks/account"))["owner"] == "own"
    assert ok(buy(p, 10, realMoney=False))["owner"] == "own"
    assert len(env.oauth.accounts["token-ann-paper"].orders) == 1 and env.alpaca.orders == {}
    ok(p.post("/api/stocks/recurring", json=RECURRING))
    assert error(live.get("/api/stocks/account")) == (403, "real_money_needed")
    assert not ok(live.get("/api/brokers/alpaca"))["connected"]


def test_the_owner_s_paper_account_can_trade_stocks_with_the_owner_s_paper_key(env: Env,
                                                                              monkeypatch: pytest.MonkeyPatch) -> None:
    """OWNER_PAPER_KEY_ID (owner, 2026-12-24): until Alpaca lets Osprey's sign-in app connect, the owner's paper
    account trades stocks with the owner's own paper key, with no sign-in. Nobody else's paper account, never the
    owner's live side, and never without the key and REAL_MONEY_PRIVY_DID."""
    from fakes import FakeAlpaca

    from osprey_api import connections

    own = FakeAlpaca()
    monkeypatch.setattr(connections, "_owner_paper_account", lambda: own)
    p, other, live = paper(env), paper(env, BEN), env.privy_client(ANN)
    take_quiz(p, QUIZ_EXPERIENCED)
    take_quiz(other, QUIZ_EXPERIENCED)
    needed = (403, "paper_account_needed")
    set_settings(dataclasses.replace(get_settings(), owner_paper_key_id="PKTEST", owner_paper_secret_key="s"))
    assert error(buy(p, 10)) == needed  # who the owner is isn't set: nobody gets the key
    set_settings(dataclasses.replace(get_settings(), real_money_privy_did=ANN))
    status = ok(p.get("/api/brokers/alpaca"))
    assert status["available"] and status["connected"] and status["byKey"]
    assert ok(buy(p, 10, realMoney=False))["owner"] == "own"
    assert len(own.orders) == 1 and env.alpaca.orders == {}
    assert error(buy(other, 10)) == needed  # another person's paper account still needs Alpaca's sign-in
    assert error(live.get("/api/stocks/account")) == (403, "real_money_needed")
    assert error(p.delete("/api/brokers/alpaca")) == (409, "connected_by_key")  # never a disconnect that does nothing
    assert ok(buy(p, 10, realMoney=False))["owner"] == "own"
    set_settings(dataclasses.replace(get_settings(), owner_paper_secret_key=""))
    assert error(buy(p, 10)) == needed and len(own.orders) == 2


def test_it_never_reaches_real_money_even_while_that_is_on(env: Env) -> None:
    invite("all")
    live, p = env.privy_client(ANN), paper(env)
    take_quiz(live, QUIZ_EXPERIENCED)
    connect_live(env, live)
    ok(live.post("/api/stocks/real-money", json=ON))

    assert ok(p.get("/api/stocks/real-money")) == {"available": False}
    assert not realmoney.allowed("paper:" + ANN)
    assert p.post("/api/stocks/real-money", json=ON).status_code == 404
    assert p.post("/api/brokers/alpaca/live/connect").status_code == 404
    assert ok(p.get("/api/real-money"))["crypto"] is None
    connect_paper(env, p)
    take_quiz(p, QUIZ_EXPERIENCED)
    assert ok(buy(p, 10, realMoney=True))["owner"] == "own"
    assert live_of(env, "ann").orders == {}
    assert ok(buy(live, 10, realMoney=True))["owner"] == "real"
    assert len(live_of(env, "ann").orders) == 1 and len(env.oauth.accounts["token-ann-paper"].orders) == 1


def test_the_app_opens_on_paper_until_there_is_a_real_money_account(env: Env) -> None:
    """/me's realMoney.started, the same in each of a person's books (the app's openOn reads it)."""
    invite("all")
    live, p = env.privy_client(ANN), paper(env)

    def started() -> bool:
        both = {ok(c.get("/api/me"))["realMoney"]["started"] for c in (live, p)}
        assert len(both) == 1
        return bool(both.pop())

    take_quiz(p, QUIZ_EXPERIENCED)
    connect_paper(env, p)
    assert not started()  # a paper account at Alpaca isn't one
    take_quiz(live, QUIZ_EXPERIENCED)
    connect_live(env, live)
    assert started()
    assert not ok(env.privy_client(BEN).get("/api/me"))["realMoney"]["started"]  # each person their own
    ok(live.delete("/api/brokers/alpaca/live"))
    assert not started()
    connect_live(env, live)
    ok(live.post("/api/stocks/real-money", json=ON))
    ok(live.post("/api/stocks/real-money", json={"on": False}))
    ok(live.delete("/api/brokers/alpaca/live"))
    assert started()  # they have used real money here
    assert not ok(live.get("/api/me"))["realMoney"]["cryptoStarted"]  # stocks only: the app opens on stocks


def test_it_starts_with_your_stock_level_and_then_keeps_its_own(env: Env) -> None:
    live = env.privy_client(ANN)
    take_quiz(live, QUIZ_EXPERIENCED)
    level = ok(live.get("/api/stocks/profile"))["level"]
    p = paper(env)
    assert ok(p.get("/api/stocks/profile"))["level"] == level is not None
    ok(p.post("/api/stocks/profile/god-mode", json={"typed": "I understand"}))
    assert ok(p.get("/api/stocks/profile"))["access"] == "god" != ok(live.get("/api/stocks/profile"))["access"]


def test_an_alpaca_paper_account_connected_before_moves_with_you(env: Env) -> None:
    with env.session() as db:
        ok(env.privy_client(ANN).get("/api/me"))
        db.add(BrokerConnection(user_key="privy:" + ANN, broker="alpaca", token_enc="x", connected_at=env.clock.now()))
        db.commit()
    assert ok(paper(env).get("/api/brokers/alpaca"))["connected"]
    assert not ok(env.privy_client(ANN).get("/api/brokers/alpaca"))["connected"]


def test_strategies_and_loss_limits_run_in_it_and_a_restart_leaves_it_alone(env: Env) -> None:
    p = paper(env)
    slug = p.get("/api/strategies").json()[0]["slug"]
    ok(p.post("/api/subscriptions", json={"strategy": slug, "mode": "approve", "allocationUsd": 1000}))
    ok(p.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 5000}))
    ok(p.put("/api/me/limits", json={"dailyLossLimitPct": 1}))
    with env.session() as db:
        pretend.stop_all(db, env.clock.now())
        assert [s.status for s in db.scalars(select(Subscription))] == ["active"]
    env.feed.prices["BTC"] = Decimal("1000")
    env.advance(minutes=5)
    with env.session() as db:
        controls.check_loss_limits(db, env.clock.now())
        user = db.get(User, "paper:" + ANN)
        assert user is not None and user.pause_reason == "daily_loss_limit"


def test_its_tax_file_says_paper(env: Env) -> None:
    r = paper(env).get("/api/tax-export.csv")
    assert r.text.startswith("# Paper money only") and "osprey-paper-trades.csv" in r.headers["content-disposition"]
