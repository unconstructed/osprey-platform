"""The owner's real book for crypto, set up end to end on fakes (no network): the fake Base mainnet (FakeChain), CoW
Protocol (FakeCow) and Privy (FakePrivyApi, which sends to the FakeChain), Osprey's policy made in the fake Privy and
Osprey's key on the owner's wallet with it, the real online check, crypto turned on with REAL MONEY, and the swap
worker driven by tick() (no thread). Used by test_real_swaps.py, test_real_worker.py and others.
"""

import dataclasses
import itertools
from dataclasses import dataclass
from datetime import date
from typing import Any

from conftest import APP_ID, Env
from fakes_real import (
    AUTH_KEY_ID,
    OWNER_DID,
    POLICY_OWNER_ID,
    RPC_URL,
    WALLET,
    FakeChain,
    FakeCow,
    FakePrivyApi,
)
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from osprey_api import accounts
from osprey_api.config import get_settings, set_settings
from osprey_api.models import Fill, RealSwap
from osprey_api.realcrypto import check, gate, policy, worker
from osprey_api.trading import router
from osprey_api.trading.intent import SubmitResult, TradeIntent

REAL_KEY = "real:" + OWNER_DID
USDC = 10**6
_keys = itertools.count(1)  # each trade's own key (a hand trade's idempotencyKey)


@dataclass
class World:
    env: Env
    chain: FakeChain
    cow: FakeCow
    privy: FakePrivyApi
    owner: TestClient
    policy_id: str
    svc: worker.Services

    @property
    def account_id(self) -> str:
        with self.env.session() as s:
            return accounts.current_account(s, REAL_KEY, self.env.clock.now()).id

    # --- money in the wallet and in the books ---

    def deposit(self, usd: int, pool: str = "free") -> None:
        """USDC arrives in the wallet and in the books (as reconciliation books it)."""
        self.chain.fund(WALLET, "USDC", usd * USDC)
        with self.env.session() as s:
            p = accounts.get_pool(s, self.account_id, pool)
            assert p is not None
            p.cash_cents += usd * 100
            s.commit()

    def hold(self, coin: str, qty_e12: int, pool: str = "free") -> None:
        """Coins in the wallet and in the books."""
        decimals = {"BTC": 8, "ETH": 18}[coin]
        units = qty_e12 // 10 ** (12 - decimals) if decimals < 12 else qty_e12 * 10 ** (decimals - 12)
        self.chain.fund(WALLET, coin, units)
        with self.env.session() as s:
            p = accounts.get_pool(s, self.account_id, pool)
            assert p is not None
            accounts.set_holding(s, p.id, coin, accounts.holdings(s, p.id).get(coin, 0) + qty_e12)
            s.commit()

    def cash(self, pool: str = "free") -> int:
        with self.env.session() as s:
            p = accounts.get_pool(s, self.account_id, pool)
            assert p is not None
            return p.cash_cents

    def held(self, coin: str, pool: str = "free") -> int:
        with self.env.session() as s:
            p = accounts.get_pool(s, self.account_id, pool)
            assert p is not None
            return accounts.holdings(s, p.id).get(coin, 0)

    def permit(self, **caps: float) -> dict[str, Any]:
        """The auto-trading permission on the real book, granted as the app does (POST /permission/grant; on the real
        book a cap left out is Osprey's own: $100 a trade, $1,000 a day). `caps`: maxPerTradeUsd, maxPerDayUsd."""
        r = self.owner.post("/api/permission/grant", json=caps)
        assert r.status_code == 200, r.text
        return dict(r.json())

    # --- trades ---

    def submit(self, coin: str, side: str, usd: float, key: str = "", **kw: Any) -> SubmitResult:
        """A trade on the real book through router.submit (a hand trade by default, with its own key)."""
        source = kw.pop("source", "manual")
        intent = TradeIntent(account_id=self.account_id, pool=kw.pop("pool", "free"), coin=coin, side=side,  # type: ignore[arg-type]
                             usd_cents=round(usd * 100), source=source, why=kw.pop("why", "A test trade."),
                             source_id=kw.pop("source_id", self.account_id if source == "manual" else "src-1"),
                             decision_key=key or f"k-{next(_keys)}", **kw)
        with self.env.session() as s:
            return router.submit(s, intent, self.env.clock.now())

    def swaps(self) -> list[RealSwap]:
        with self.env.session() as s:
            return list(s.scalars(select(RealSwap).order_by(RealSwap.queue_no)))

    def swap(self, swap_id: str) -> RealSwap:
        with self.env.session() as s:
            found = s.get(RealSwap, swap_id)
            assert found is not None
            return found

    def fills(self) -> list[Fill]:
        with self.env.session() as s:
            return list(s.scalars(select(Fill).where(Fill.user_key == REAL_KEY).order_by(Fill.at)))

    def count(self, model: Any) -> int:
        with self.env.session() as s:
            return int(s.scalar(select(func.count()).select_from(model)) or 0)

    # --- the worker ---

    def tick(self, n: int = 1, seconds: float = 2) -> None:
        for _ in range(n):
            worker.tick(self.env.clock.now())
            self.env.advance(seconds=seconds)

    def drive(self, rounds: int = 40, seconds: float = 2) -> None:
        """Ticks and mines until no swap is on its way (`seconds`: 10 when orders run out, 90 s each)."""
        for _ in range(rounds):
            if not any(s.status in ("queued", "working") for s in self.swaps()):
                return
            worker.tick(self.env.clock.now())
            self.chain.mine()
            self.env.advance(seconds=seconds)
        raise AssertionError("swaps still on their way")

    def ready(self, *coins: str) -> None:
        """CoW's relayer is approved for these coins already (and USDC): no setup is needed."""
        for coin in ("USDC", *coins):
            self.chain.allow(WALLET, coin)

    def rpc(self) -> list[Any]:
        """Each signing Privy was asked for: orders and approvals."""
        return self.privy.rpc_requests()

    def orders(self) -> list[Any]:
        """The orders Privy was asked to sign (their messages)."""
        return [b["params"]["typed_data"]["message"] for b in self.rpc() if b["method"] == "eth_signTypedData_v4"]

    def approvals(self) -> list[Any]:
        """The approvals Privy was asked for (their transactions)."""
        return [b["params"]["transaction"] for b in self.rpc() if b["method"] == "eth_sendTransaction"]


def make(env: Env, **settings: Any) -> World:
    chain = FakeChain()
    chain.clock = lambda: int(env.clock.now().timestamp())
    chain.time = chain.clock()
    fake = FakePrivyApi(chain)
    cow = FakeCow(chain, fake.signed)
    fake.app_id = APP_ID  # the server's PRIVY_APP_ID
    set_settings(dataclasses.replace(get_settings(), **{
        "privy_app_secret": fake.secret, "privy_auth_key": fake.auth_key, "privy_auth_key_id": AUTH_KEY_ID,
        "privy_policy_owner_id": POLICY_OWNER_ID, "real_money_privy_did": OWNER_DID,
        "base_mainnet_rpc_url": RPC_URL, "privy_policy_id": "none-yet", **settings}))
    policy_id = policy.create(fake.privy(auth_key=""), POLICY_OWNER_ID, date(2026, 11, 30))
    set_settings(dataclasses.replace(get_settings(), privy_policy_id=policy_id))
    fake.add_signer(policy_ids=[policy_id])  # what the app's addSigners does
    privy, rpc = fake.privy(), chain.client()
    gate.set_checker(check.checker(privy, rpc))
    svc = worker.Services(rpc, cow.client(), privy)
    worker.set_services(svc)
    owner = TestClient(env.app, base_url="http://localhost:8000",  # the port forward: real money only there
                       headers={"Authorization": f"Bearer {env.privy.token(OWNER_DID)}", "X-Osprey-Book": "real"})
    r = owner.post("/api/real-money/crypto", json={"on": True, "confirm": "REAL MONEY"})
    assert r.status_code == 200, r.text
    return World(env, chain, cow, fake, owner, policy_id, svc)


def teardown() -> None:
    worker.set_services(None)
    gate.set_checker(None)
