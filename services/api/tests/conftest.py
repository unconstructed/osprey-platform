"""Test app on a temporary SQLite file, a fixed clock, a fake price feed and a fake Privy JWKS. No network.

Use the `env` fixture: env.client (no auth), env.device_client(), env.privy.token(), env.set_price(),
env.session(), env.user_key(client), env.clock.advance(seconds=...), scheduler.run_job(name, env.clock.now()).
Stock mixes: engine_round(env) plays engine-stocks once (work list, the real stock_mix.decide, decisions).
Stock rules: add_rule_test(env, user_key, rule) adds a finished Test it first; run_fill(env, run_id, ...) records a
filled order of a run, as if it had traded; rule_round(env, closes) plays engine-stocks once for the rules (the real
stock_rules.decide).
"""

import json
import re
import uuid
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from fakes import FakeAlpaca, FakeOAuth
from fastapi import FastAPI
from fastapi.testclient import TestClient
from osprey_strategies import stock_mix, stock_rules
from sqlalchemy.orm import Session

from osprey_api import db, stocks
from osprey_api.clock import FixedClock
from osprey_api.config import Settings
from osprey_api.main import create_app
from osprey_api.models import StockMixOrder, StockOrder, StockRebalance, StockSubscription, StockTest
from osprey_api.prices import Candle, Listing, PriceService, get_prices
from osprey_api.risklevels import COIN_NAMES

T0 = datetime(2026, 11, 30, 12, 0, tzinfo=UTC)
APP_ID = "test-privy-app"
ENGINE_TOKEN, ADMIN_TOKEN = "engine-test-token", "admin-test-token"
START_PRICES = {"BTC": "50000", "ETH": "2000", "SOL": "70", "XRP": "0.5", "DOGE": "0.2", "ADA": "0.4",
                "LINK": "15", "AVAX": "30", "LTC": "80", "AAVE": "150", "UNI": "8", "AERO": "1.2"}
FIXTURES = Path(__file__).resolve().parents[3] / "packages" / "shared" / "fixtures" / "api"


class FakeFeed:
    """Set `prices` and `bars`; the PriceService reads them on refresh."""

    def __init__(self) -> None:
        self.prices = {c: Decimal(p) for c, p in START_PRICES.items()}
        self.bars: dict[str, list[Candle]] = {}
        self.calls: list[tuple[str, int]] = []  # (coin, granularity) of each candles call
        self.fail = False  # candles raises, as when Coinbase is down
        self.names: dict[str, str] = {}
        self.listing_calls = 0
        self.listing_fail = False  # listings raises

    def listings(self) -> list[Listing]:
        """Coinbase's product list: every coin in `prices` (named from `names`, else the featured names)."""
        self.listing_calls += 1
        if self.listing_fail:
            raise RuntimeError("listing down")
        return [Listing(c, self.names.get(c) or COIN_NAMES.get(c, c), p) for c, p in self.prices.items()]

    def candles(self, coin: str, start: datetime, end: datetime, granularity: int = 300) -> list[Candle]:
        self.calls.append((coin, granularity))
        if self.fail:
            raise RuntimeError("feed down")
        return [b for b in self.bars.get(coin, []) if start.timestamp() <= b.t <= end.timestamp()]


class FakePrivy:
    """A generated ES256 key standing in for Privy's JWKS."""

    def __init__(self) -> None:
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.kid = "test-key-1"

    def jwks(self) -> dict[str, Any]:
        jwk = json.loads(jwt.algorithms.ECAlgorithm.to_jwk(self.key.public_key()))
        return {"keys": [jwk | {"kid": self.kid, "alg": "ES256", "use": "sig"}]}

    def token(self, sub: str = "did:privy:tester1", aud: str = APP_ID, iss: str = "privy.io",
              expires_in: int = 3600) -> str:
        now = datetime.now(UTC)  # PyJWT checks exp against the real clock
        claims = {"sub": sub, "aud": aud, "iss": iss, "iat": now, "exp": now + timedelta(seconds=expires_in)}
        return jwt.encode(claims, self.key, algorithm="ES256", headers={"kid": self.kid})


@dataclass
class Env:
    app: FastAPI
    client: TestClient
    clock: FixedClock
    feed: FakeFeed
    privy: FakePrivy
    alpaca: FakeAlpaca
    oauth: FakeOAuth

    @property
    def prices(self) -> PriceService:
        return get_prices()

    def set_price(self, coin: str, price: str | float) -> None:
        """Sets the feed's price and refreshes every quote at the current (fixed) time."""
        self.feed.prices[coin] = Decimal(str(price))
        self.prices.refresh_quotes(self.clock.now())

    def advance(self, **delta: float) -> datetime:
        """Moves the clock and refreshes quotes, so prices stay fresh."""
        t = self.clock.advance(**delta)
        self.prices.refresh_quotes(t)
        return t

    def device_client(self, device_id: str | None = None) -> TestClient:
        return TestClient(self.app, headers={"X-Device-Id": device_id or str(uuid.uuid4())})

    def privy_client(self, sub: str = "did:privy:tester1") -> TestClient:
        return TestClient(self.app, headers={"Authorization": f"Bearer {self.privy.token(sub)}"})

    def session(self) -> Session:
        return db.new_session()


@pytest.fixture
def env(tmp_path: Path) -> Iterator[Env]:
    clock, feed, privy, alpaca, oauth = FixedClock(T0), FakeFeed(), FakePrivy(), FakeAlpaca(), FakeOAuth()
    settings = Settings(database_url=f"sqlite:///{tmp_path / 'test.db'}", privy_app_id=APP_ID,
                        engine_token=ENGINE_TOKEN, admin_token=ADMIN_TOKEN, dev_tools=True, pretend_money=True,
                        run_scheduler=False, pretend_ach_seconds=20, broker_token_key="test-broker-token-key")
    app = create_app(settings, clock, feed, privy.jwks, stock_market=alpaca, stock_broker=alpaca,
                     oauth=oauth)
    get_prices().refresh_quotes(clock.now())
    yield Env(app, TestClient(app), clock, feed, privy, alpaca, oauth)


@pytest.fixture
def user(env: Env) -> TestClient:
    """A device user with a fresh 10,000 USD account."""
    return env.device_client()


# Stocks risk quiz answers (osprey_api/stocklevels.py QUIZ): all lowest (Cash-first), all middle (Steady), all highest
# (Explorer: Standard access, so single stocks).
QUIZ_CAREFUL = {"drop": "sell", "when": "year", "experience": "none", "income": "unsteady", "savings": "most",
                "goal": "keep"}
QUIZ_MIDDLE = {"drop": "wait", "when": "few_years", "experience": "funds", "income": "mostly", "savings": "some",
               "goal": "grow"}
QUIZ_EXPERIENCED = {"drop": "buy_more", "when": "later", "experience": "stocks", "income": "steady",
                    "savings": "little", "goal": "most"}


def take_quiz(client: TestClient, answers: dict[str, str]) -> dict[str, Any]:
    r = client.post("/api/stocks/quiz", json={"answers": answers})
    assert r.status_code == 200, r.text
    out: dict[str, Any] = r.json()
    return out


UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")


def save_fixture(name: str, data: Any) -> None:
    """Writes an example response to packages/shared/fixtures/api/<name>.json (the TS side checks its shape).
    Random ids become 00000000-0000-4000-8000-000000000001, ...2, ... in order, so the files only change when the
    responses do."""
    ids: dict[str, str] = {}
    text = UUID.sub(lambda m: ids.setdefault(m[0], f"00000000-0000-4000-8000-{len(ids) + 1:012d}"),
                    json.dumps(data, indent=2))
    FIXTURES.mkdir(parents=True, exist_ok=True)
    (FIXTURES / f"{name}.json").write_text(text + "\n")


# SPY's daily closes for engine_round: rising, so the S&P 500 is above its 200-day average (gain protection off).
SPY_UP = [400.0 + i for i in range(240)]
SPY_DOWN = [640.0 - i for i in range(240)]  # falling: below its average (gain protection on)


def engine_round(env: Env, closes: list[float] | None = None) -> dict[str, Any]:
    """engine-stocks, once, for the stock mixes: GET the stock-mix work list, decide each mix with the real
    stock_mix.decide on `closes` (SPY_UP by default), POST the decisions. Stock rules on the list are left for
    rule_round. Returns {"work" (the mixes'), "decisions", "result"}."""
    eng = {"Authorization": f"Bearer {ENGINE_TOKEN}"}
    r = env.client.get("/api/internal/strategies/stock-mix/work", headers=eng)
    assert r.status_code == 200, r.text
    work: list[dict[str, Any]] = [j for j in r.json()["subscriptions"] if j.get("kind", "mix") == "mix"]
    out = []
    for job in work:
        d = stock_mix.decide(closes or SPY_UP, job["settings"], job["state"], job["book"]["weights"],
                             job["book"]["value"], date.fromisoformat(job["asOf"]))
        out.append({"subscriptionId": job["id"], "rev": job["rev"], "state": d.state, "targets": d.targets,
                    "reason": d.reason, "at": env.clock.now().isoformat()})
    result = env.client.post("/api/internal/decisions", headers=eng, json={"decisions": out}).json() if out else {}
    return {"work": work, "decisions": out, "result": result}


def weekdays(end: date, n: int) -> list[str]:
    """The `n` weekdays up to `end`, oldest first (ISO): the sessions of rule_round's closes."""
    out: list[str] = []
    d = end
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d.isoformat())
        d -= timedelta(days=1)
    return out[::-1]


def rule_round(env: Env, closes: Mapping[str, Sequence[float]]) -> dict[str, Any]:
    """engine-stocks, once, for the stock rules: GET the stock-mix work list, decide each rule with the real
    stock_rules.decide on `closes` (each symbol's daily closes, oldest first, the last on the item's asOf, one a
    weekday), POST the decisions as engine-stocks does (actions; [] for a state-only one). Returns {"work" (the
    rules'), "decisions", "result"}."""
    eng = {"Authorization": f"Bearer {ENGINE_TOKEN}"}
    r = env.client.get("/api/internal/strategies/stock-mix/work", headers=eng)
    assert r.status_code == 200, r.text
    work: list[dict[str, Any]] = [j for j in r.json()["subscriptions"] if j.get("kind") == "rule"]
    out = []
    for job in work:
        end = date.fromisoformat(job["asOf"])
        bars = {s: list(zip(weekdays(end, len(c)), c, strict=True)) for s, c in closes.items()}
        d = stock_rules.decide(job["rule"], bars, job["state"], job["facts"], job["asOf"])
        out.append({"subscriptionId": job["id"], "rev": job["rev"], "state": d.state, "targets": None,
                    "reason": None, "actions": [a.to_json() for a in d.actions], "at": env.clock.now().isoformat()})
    result = env.client.post("/api/internal/decisions", headers=eng, json={"decisions": out}).json() if out else {}
    return {"work": work, "decisions": out, "result": result}


def add_rule_test(env: Env, user_key: str, rule: dict[str, Any], status: str = "done") -> str:
    """A finished Test it first of a stock rule's settings (the engine's part, done by hand here)."""
    with env.session() as s:
        t = StockTest(user_key=user_key, key="k", settings={"rule": stock_rules.validate(rule)}, as_of="2026-11-27",
                      status=status, created_at=env.clock.now())
        s.add(t)
        s.commit()
        return t.id


def run_fill(env: Env, run_id: str, symbol: str, side: str, qty: str, price: str, *, lots: list[str] | None = None,
             ref: list[Any] | None = None, filled: str | None = None) -> str:
    """A filled market order of a run (a stock mix's or rule's), recorded as the API records one it sent (its order,
    its stock_mix_orders link and a done rebalance whose leg names `lots` and `ref`), with the paper account
    (FakeAlpaca, Osprey's or the customer's own) moved to match. `filled`: a part fill of `qty` (the rest cancelled).
    Returns the order's id."""
    q, p = Decimal(qty), Decimal(price)
    got = Decimal(filled) if filled is not None else q
    now = env.clock.now()
    oid = str(uuid.uuid4())
    with env.session() as s:
        run = s.get(StockSubscription, run_id)
        assert run is not None
        owner, user_key = run.owner, run.user_key
        leg: dict[str, Any] = {"symbol": symbol, "side": side, "usdCents": int(q * p * 100),
                               "qty": qty if side == "sell" else None, "orderId": oid, "phase": side,
                               "status": None, "reason": None}
        if lots is not None:
            leg["lots"] = lots
        if ref is not None:
            leg["ref"] = ref
        rb = StockRebalance(id=str(uuid.uuid4()), subscription_id=run_id, user_key=user_key, created_at=now,
                            expires_at=now, why="A test trade.", targets={}, legs=[leg], mode="approve", status="done")
        s.add_all([rb, StockOrder(id=oid, user_key=user_key, owner=owner, broker="alpaca", at=now, symbol=symbol,
                                  side=side, usd_cents=int(q * p * 100), qty=q if side == "sell" else None,
                                  status="filled" if got == q else "canceled", market_open=True,
                                  filled_qty=got, filled_price=p, updated_at=now),
                   StockMixOrder(order_id=oid, subscription_id=run_id, rebalance_id=rb.id)])
        s.commit()
    acct = env.alpaca if owner == "osprey" else env.oauth.accounts[next(iter(env.oauth.accounts))]
    sign = 1 if side == "buy" else -1
    acct.cash -= sign * got * p
    acct.held[symbol] = acct.held.get(symbol, Decimal(0)) + sign * got
    acct.cost[symbol] = acct.cost.get(symbol, Decimal(0)) + sign * got * p
    stocks.get_stocks().forget_holdings(stocks.cache_key(owner, user_key))
    return oid


def sign_in(env: Env, user: TestClient, code: str = "abc") -> httpx.Response:
    """Connects the user's own Alpaca paper account (FakeOAuth: the token is "token-<code>")."""
    url = user.post("/api/brokers/alpaca/connect").json()["url"]
    state = parse_qs(urlparse(url).query)["state"][0]
    return env.client.get("/api/brokers/alpaca/callback", params={"state": state, "code": code})


def pytest_configure(config: pytest.Config) -> None:
    config.addinivalue_line("markers", "lab_mixes: see the real Osprey stock mixes (test_stock_mixes.old_mixes)")
