"""Real money for crypto (osprey_api/realcrypto/): the real book behind X-Osprey-Book: real, the owner's and each
invited customer's, its $0 account, the routes it may use, the crypto switch (typed REAL MONEY, the admin only off, off
at a start without the config), the real coins, the new tables, and Demo untouched. No network: the online check is a
fake.
"""

import dataclasses
import json
import logging
import re
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from conftest import ADMIN_TOKEN, Env, save_fixture
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from osprey_api import accounts, realmoney, scheduler
from osprey_api.clock import get_clock
from osprey_api.config import Settings, from_env, get_settings, set_settings
from osprey_api.ledger import AppendOnlyError
from osprey_api.main import create_app
from osprey_api.models import Account, Fill, LedgerEntry, Pool, RealSignLog, RealSwap, RealWallet, User
from osprey_api.money import FillError
from osprey_api.realcrypto import coins, gate
from osprey_api.trading import router
from osprey_api.trading.execute import execute_fill
from osprey_api.trading.intent import TradeIntent

OWNER_DID = "did:privy:owner-1"
REAL_KEY = "real:" + OWNER_DID
REAL = {"X-Osprey-Book": "real"}
LOCAL = "http://localhost:8000"  # the port forward: the real book is only reached there
ON = {"on": True, "confirm": "REAL MONEY"}
ADDRESS = "0x" + "ab" * 20
# Stand-ins for the secrets: they must never show in an answer, a log or a repr.
SECRETS = {"privy_app_secret": "privy-app-secret-STANDIN", "privy_auth_key": "privy-auth-key-STANDIN",
           "base_mainnet_rpc_url": "https://rpc.example/v2/RPCKEY-STANDIN"}
CONFIG = {**SECRETS, "real_money_privy_did": OWNER_DID, "privy_auth_key_id": "auth-key-id-1",
          "privy_policy_id": "policy-1", "privy_policy_owner_id": "key-quorum-1"}
REAL_COINS_JSON = Path(__file__).resolve().parents[3] / "packages" / "shared" / "real-coins.json"


def configure(**changes: Any) -> None:
    """The server's real-money crypto config, as from .env (`changes` override it)."""
    set_settings(dataclasses.replace(get_settings(), **{**CONFIG, **changes}))


def wallet_found(did: str) -> gate.WalletCheck:
    assert did == OWNER_DID
    return gate.WalletCheck(wallet_id="wallet-1", address=ADDRESS, policy_hash="hash-1")


def real(env: Env, did: str = OWNER_DID) -> TestClient:
    return TestClient(env.app, base_url=LOCAL, headers={"Authorization": f"Bearer {env.privy.token(did)}", **REAL})


def ok(r: Any) -> Any:
    assert r.status_code == 200, r.text
    return r.json()


def error(r: Any) -> tuple[int, str]:
    return r.status_code, r.json()["error"]["code"]


@pytest.fixture
def owner(env: Env) -> TestClient:
    """The owner's real book, on a server set up for real money for crypto, whose online check finds the wallet."""
    configure()
    gate.set_checker(wallet_found)
    return real(env)


def test_the_owner_check_is_one_helper_and_crypto_needs_no_stock_key(env: Env) -> None:
    configure()
    assert realmoney.is_owner("privy:" + OWNER_DID) and not realmoney.is_owner("device:" + OWNER_DID)
    assert not realmoney.is_owner(REAL_KEY) and not realmoney.is_owner("privy:did:privy:someone-else")
    assert not realmoney.allowed("privy:" + OWNER_DID)  # stocks' real money needs the live Alpaca key ...
    assert gate.may_use(OWNER_DID) and gate.is_open(REAL_KEY) and gate.configured()  # ... crypto doesn't
    for did in ("", "owner-1", "did:privy:"):
        configure(real_money_privy_did=did)
        assert realmoney.owner_did() is None and not realmoney.is_owner("privy:" + did) and not gate.may_use(did)


def test_settings_from_env_hide_the_secrets(monkeypatch: pytest.MonkeyPatch) -> None:
    env = {"PRIVY_APP_SECRET": SECRETS["privy_app_secret"], "PRIVY_AUTH_KEY": SECRETS["privy_auth_key"],
           "BASE_MAINNET_RPC_URL": SECRETS["base_mainnet_rpc_url"],
           "PRIVY_POLICY_ID": " policy-1 ", "REAL_MONEY_CRYPTO_MAX_TRADE_USD": "50",
           "REAL_MONEY_CRYPTO_MAX_GAP_PCT": "two", "REAL_MONEY_CRYPTO_DRY_RUN": "1",
           "REAL_MONEY_CRYPTO_COINS": "BTC"}
    for k, v in env.items():
        monkeypatch.setenv(k, v)
    s = from_env()
    assert (s.privy_app_secret, s.privy_policy_id, s.real_money_crypto_max_trade_usd) == (
        SECRETS["privy_app_secret"], "policy-1", 50.0)
    assert s.real_money_crypto_max_gap_pct == 0  # a typo reads as 0: off
    assert s.real_money_crypto_max_total_usd == 500 and s.real_money_crypto_max_day_usd == 1000
    assert s.real_money_crypto_dry_run and s.real_money_crypto_coins == "BTC"
    for secret in SECRETS.values():
        assert secret not in repr(s)
    defaults = Settings()
    assert (defaults.real_money_crypto_max_trade_usd, defaults.real_money_crypto_max_gap_pct) == (100, 1.5)
    assert not defaults.real_money_crypto_dry_run


def test_the_config_must_be_complete_and_sane(env: Env) -> None:
    assert [r.code for r in gate.config_reasons()] == ["not_set_up", "config_missing"]
    configure()
    assert gate.config_reasons() == []
    configure(base_mainnet_rpc_url="", privy_policy_id="")
    (r,) = gate.config_reasons()
    assert r.code == "config_missing" and r.message == "Not set on the server: PRIVY_POLICY_ID, BASE_MAINNET_RPC_URL."
    for bad in ({"real_money_crypto_max_day_usd": 0.0}, {"real_money_crypto_max_gap_pct": 0.0},
                {"real_money_crypto_max_gap_pct": 20.0},
                {"real_money_crypto_max_trade_usd": 600.0}):
        configure(**bad)
        assert [r.code for r in gate.config_reasons()] == ["bad_caps"], bad
        configure(**{k: getattr(Settings(), k) for k in bad})
    configure(privy_policy_owner_id=get_settings().privy_app_id)
    assert [r.code for r in gate.config_reasons()] == ["bad_policy_owner"]
    configure(real_money_crypto_coins="PEPE")  # not a real coin
    assert [r.code for r in gate.config_reasons()] == ["no_coins"]


def test_the_real_coins_match_the_shared_file() -> None:
    shared = json.loads(REAL_COINS_JSON.read_text())
    assert shared["chainId"] == coins.CHAIN_ID == 8453 and shared["cash"] == coins.CASH == "USDC"
    assert [(c["coin"], c["token"], c["address"], c["decimals"], c["decimalsConfirmed"], tuple(c["sources"]),
             c["verifiedAt"]) for c in shared["coins"]] == [
        (c.coin, c.token, c.address, c.decimals, c.decimals_confirmed, c.sources, c.verified_at)
        for c in coins.REAL_COINS]
    assert [(c.coin, c.token, c.decimals) for c in coins.REAL_COINS[:3]] == [
        ("USDC", "USDC", 6), ("ETH", "WETH", 18), ("BTC", "cbBTC", 8)]
    # 36 coins from the research of 2026-12-16 (IOTX left out); the addresses pinned exactly.
    assert len(coins.REAL_COINS) == 36 and "IOTX" not in {c.coin for c in coins.REAL_COINS}
    pinned = {c.coin: c.address for c in coins.REAL_COINS}
    assert pinned["USDC"] == "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
    assert pinned["ETH"] == "0x4200000000000000000000000000000000000006"
    assert pinned["BTC"] == "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf"
    assert pinned["XRP"] == "0xcb585250f852C6c6bf90434AB21A00f02833a4af"
    assert pinned["SOL"] == "0x311935Cd80B76769bF2ecC9D8Ab7635b2139cf82"
    assert pinned["AERO"] == "0x940181a94A35A4569E4529A3CDfB74e38FD98631"
    assert {c.coin: c.token for c in coins.REAL_COINS if c.token != c.coin} == {
        "ETH": "WETH", "BTC": "cbBTC", "XRP": "cbXRP", "DOGE": "cbDOGE", "LTC": "cbLTC", "ADA": "cbADA"}
    assert [c.coin for c in coins.REAL_COINS if not c.decimals_confirmed] == ["XRP", "DOGE", "SOL", "ENA"]
    assert all(re.fullmatch(r"0x[0-9a-fA-F]{40}", c.address) for c in coins.REAL_COINS)
    assert len({c.address.lower() for c in coins.REAL_COINS}) == len({c.coin for c in coins.REAL_COINS}) == 36
    assert all(c.sources and c.verified_at == "2026-12-16" for c in coins.REAL_COINS)


def test_the_coins_traded_can_only_be_narrowed(env: Env) -> None:
    assert coins.tradable() == ("ETH", "BTC") and coins.is_tradable("BTC") and not coins.is_tradable("USDC")
    assert not coins.is_tradable("SOL")
    configure(real_money_crypto_coins="btc, PEPE")  # a coin that isn't a real coin is ignored
    assert coins.tradable() == ("BTC",)
    assert [c["coin"] for c in coins.json_list()] == ["USDC", "BTC"]
    configure(real_money_crypto_coins="AERO,sol, BTC")  # the liquidity check's line; the list's order
    assert coins.tradable() == ("BTC", "AERO", "SOL") and not coins.is_tradable("ETH")


def test_unset_coins_trade_btc_and_eth_only_never_the_whole_list(env: Env) -> None:
    configure(real_money_crypto_coins="")
    assert coins.tradable() == ("ETH", "BTC")  # the old code gave every listed coin
    assert [c["coin"] for c in coins.json_list()] == ["USDC", "ETH", "BTC"]


def test_the_wallet_is_read_for_the_coins_traded_and_any_coin_it_holds(env: Env) -> None:
    configure(real_money_crypto_coins="")
    assert [c.coin for c in coins.watched()] == ["USDC", "ETH", "BTC"]
    assert [c.coin for c in coins.watched({"USDC": "5", "AERO": "7", "SOL": "0"})] == ["USDC", "ETH", "BTC", "AERO"]
    assert [c.coin for c in coins.watched({"USDC": "5"}, booked={"SOL"})] == ["USDC", "ETH", "BTC", "SOL"]


def test_the_real_book_is_the_owners_alone(env: Env) -> None:
    configure()
    me = ok(real(env).get("/api/me"))
    theirs = {"allowed": True, "started": False, "cryptoStarted": False, "coinbase": False}
    nobodys = {**theirs, "allowed": False}
    assert (me["userKey"], me["kind"], me["realMoney"]) == (REAL_KEY, "real", theirs)
    save_fixture("me-real", me)
    demo = ok(env.privy_client(OWNER_DID).get("/api/me"))  # the owner without the header: Demo, as today
    assert demo["userKey"] == "privy:" + OWNER_DID and demo["realMoney"] == theirs
    assert demo["accountId"] != me["accountId"]
    assert ok(env.privy_client("did:privy:someone").get("/api/me"))["realMoney"] == nobodys
    assert ok(env.device_client().get("/api/me"))["realMoney"] == nobodys
    for client in (TestClient(env.app, base_url=LOCAL,
                              headers={"X-Device-Id": "00000000-0000-4000-8000-000000000001", **REAL}),
                   TestClient(env.app, base_url=LOCAL, headers=REAL), real(env, "did:privy:someone")):
        for path in ("/api/me", "/api/account", "/api/activity", "/api/real-money"):
            assert error(client.get(path)) == (403, "real_money_not_allowed"), path
    assert error(TestClient(env.app, base_url=LOCAL, headers={"Authorization": "Bearer nonsense", **REAL})
                 .get("/api/me")) == (
        401, "signed_out")
    other_book = TestClient(env.app, headers={"Authorization": f"Bearer {env.privy.token(OWNER_DID)}",
                                              "X-Osprey-Book": "demo"})
    assert error(other_book.get("/api/me")) == (400, "bad_book")
    configure(real_money_privy_did="")  # the DID taken away: nobody reaches the real book
    assert error(real(env).get("/api/me")) == (403, "real_money_not_allowed")
    with env.session() as s:
        assert {u.key: u.kind for u in s.scalars(select(User))}.get(REAL_KEY) == "real"
        assert s.scalar(select(func.count()).select_from(User).where(User.kind == "real")) == 1


# --- invited customers ---

ANN, BEN = "did:privy:ann", "did:privy:ben"
PUBLIC = "https://app.trade-osprey.com"
TUNNEL = {"CF-Connecting-IP": "203.0.113.7"}


def customer(env: Env, did: str) -> TestClient:
    """Someone's real book from the public address, through Cloudflare."""
    return TestClient(env.app, base_url=PUBLIC,
                      headers={"Authorization": f"Bearer {env.privy.token(did)}", **REAL, **TUNNEL})


def wallets_found(did: str) -> gate.WalletCheck:
    """Each person's own wallet."""
    n = {OWNER_DID: 1, ANN: 2, BEN: 3}[did]
    return gate.WalletCheck(wallet_id=f"wallet-{n}", address="0x" + f"{n:02x}" * 20, policy_hash="hash-1")


def test_nobody_but_the_owner_unless_the_invite_list_lets_them_in(env: Env) -> None:
    configure()
    assert not gate.invited(ANN) and not gate.may_use(ANN) and not gate.allowed("privy:" + ANN)
    assert error(customer(env, ANN).get("/api/account")) == (403, "real_money_not_allowed")
    configure(real_money_crypto_invited_dids=f" {ANN}, did:privy: nonsense")
    assert gate.may_use(ANN) and gate.is_open("real:" + ANN) and gate.allowed("privy:" + ANN)
    assert not gate.may_use(BEN) and not gate.may_use("did:privy:") and not gate.may_use("nonsense")
    assert not gate.invited(OWNER_DID) and gate.may_use(OWNER_DID)
    for key in ("device:" + ANN, "paper:" + ANN, ANN):
        assert not gate.allowed(key) and not gate.is_open(key)
    configure(real_money_crypto_invited_dids="ALL")
    assert gate.may_use(ANN) and gate.may_use(BEN) and gate.invited(OWNER_DID) and not gate.may_use("someone")
    assert not realmoney.invited("privy:" + ANN)  # stocks have their own list
    configure(real_money_privy_did="", real_money_crypto_invited_dids=ANN)  # customers without an owner
    assert gate.configured() and gate.may_use(ANN) and not gate.may_use(OWNER_DID)


def test_customers_come_in_from_the_public_address_and_the_owner_only_when_listed(env: Env) -> None:
    configure(real_money_crypto_invited_dids=ANN)
    assert ok(customer(env, ANN).get("/api/me"))["userKey"] == "real:" + ANN
    assert error(customer(env, BEN).get("/api/me")) == (403, "real_money_not_allowed")
    assert error(customer(env, OWNER_DID).get("/api/me")) == (403, "real_money_local_only")
    device = TestClient(env.app, base_url=PUBLIC, headers={
        "X-Device-Id": "00000000-0000-4000-8000-000000000001", **REAL, **TUNNEL})
    assert error(device.get("/api/me")) == (403, "real_money_not_allowed")
    configure(real_money_crypto_invited_dids="all")
    assert ok(customer(env, OWNER_DID).get("/api/me"))["userKey"] == REAL_KEY


def test_each_customer_has_their_own_book_wallet_and_switch(env: Env) -> None:
    configure(real_money_crypto_invited_dids="all")
    gate.set_checker(wallets_found)
    ann, ben = customer(env, ANN), customer(env, BEN)
    theirs = {"allowed": True, "started": False, "cryptoStarted": False, "coinbase": False}
    assert ok(env.privy_client(ANN).get("/api/me"))["realMoney"] == theirs
    assert ok(ann.post("/api/real-money/crypto", json=ON))["crypto"]["wallet"]["address"] == "0x" + "02" * 20
    assert not ok(ben.get("/api/real-money"))["crypto"]["on"]
    assert ok(ben.post("/api/real-money/crypto", json=ON))["crypto"]["wallet"]["address"] == "0x" + "03" * 20
    assert ok(ann.get("/api/me"))["accountId"] != ok(ben.get("/api/me"))["accountId"]
    assert not ok(ann.post("/api/real-money/crypto", json={"on": False}))["crypto"]["on"]
    assert ok(ben.get("/api/real-money"))["crypto"]["on"]  # one person's switch never moves another's
    waiting = ok(env.privy_client(BEN).get("/api/real-money"))
    assert waiting == {"allowed": True, "crypto": None, "realBook": {"unread": 0, "approvals": 0, "cryptoOn": True}}
    with env.session() as s:
        rows = {r.user_key: (r.privy_did, r.wallet_id) for r in s.scalars(select(RealWallet))}
    assert rows == {"real:" + ANN: (ANN, "wallet-2"), "real:" + BEN: (BEN, "wallet-3")}
    admin = {"Authorization": f"Bearer {ADMIN_TOKEN}"}
    assert ok(env.client.post("/api/admin/real-money/crypto/off", headers=admin))["turnedOff"] == 1
    assert ok(env.privy_client(BEN).get("/api/inbox"))[0]["title"] == "Real money: Real money for crypto is off"
    assert not [m for m in ok(env.privy_client(ANN).get("/api/inbox")) if "crypto is off" in m["title"]]


def test_a_customer_taken_off_the_list_is_off_at_once_and_for_good_at_the_next_start(env: Env) -> None:
    configure(real_money_crypto_invited_dids=f"{ANN},{BEN}")
    gate.set_checker(wallets_found)
    for did in (ANN, BEN):
        ok(customer(env, did).post("/api/real-money/crypto", json=ON))
    configure(real_money_crypto_invited_dids=BEN)
    with env.session() as s:
        assert not gate.crypto_on(s, "real:" + ANN) and gate.crypto_on(s, "real:" + BEN)
    assert error(customer(env, ANN).get("/api/account")) == (403, "real_money_not_allowed")
    restart(env, real_money_crypto_invited_dids=BEN)
    configure(real_money_crypto_invited_dids="all")
    with env.session() as s:
        assert not gate.crypto_on(s, "real:" + ANN) and gate.crypto_on(s, "real:" + BEN)


def test_the_deposit_test_mode_is_the_owners_alone(env: Env) -> None:
    configure(real_money_crypto_invited_dids="all", real_money_crypto_deposit_test=True)
    gate.set_checker(wallets_found)
    ours = ok(real(env).post("/api/real-money/crypto", json=ON))["crypto"]["wallet"]
    theirs = ok(customer(env, ANN).post("/api/real-money/crypto", json=ON))["crypto"]["wallet"]
    assert ours["depositTest"] is True and theirs["depositTest"] is False


def test_a_customer_never_reads_what_the_server_is_missing(env: Env) -> None:
    configure(real_money_crypto_invited_dids=ANN, base_mainnet_rpc_url="")
    status = ok(customer(env, ANN).get("/api/real-money"))["crypto"]
    assert not status["ready"] and [r["message"] for r in status["reasons"]] == [gate.NOT_SET_UP]
    r = customer(env, ANN).post("/api/real-money/crypto", json=ON)
    assert error(r) == (503, "real_money_off") and r.json()["error"]["message"] == gate.NOT_SET_UP
    r = real(env).post("/api/real-money/crypto", json=ON)  # the owner sees it
    assert error(r) == (503, "real_money_off") and "BASE_MAINNET_RPC_URL" in r.json()["error"]["message"]


def test_the_real_book_starts_at_zero_and_never_gets_pretend_cash(env: Env) -> None:
    configure()
    book = real(env)
    acc = ok(book.get("/api/account"))
    assert (acc["startUsd"], acc["totalValueUsd"], acc["free"]["cash"], acc["pnlUsd"]) == (0, 0, 0, 0)
    assert error(book.post("/api/account/reset")) == (403, "not_on_real_money")
    assert error(book.post("/api/account/cash", json={"usd": 50})) == (403, "not_on_real_money")
    with env.session() as s:
        s.get(User, REAL_KEY).daily_loss_limit_pct = 10.0  # type: ignore[union-attr]
        s.commit()
    env.advance(minutes=10)
    assert scheduler.run_due(env.clock.now())  # every job, the loss limits and catch-ups included
    with env.session() as s:
        (account,) = s.scalars(select(Account).where(Account.user_key == REAL_KEY)).all()
        assert account.start_cents == 0
        assert [p.cash_cents for p in s.scalars(select(Pool).where(Pool.account_id == account.id))] == [0]
        assert accounts.current_account(s, REAL_KEY, env.clock.now()).id == account.id
        assert not s.get(User, REAL_KEY).paused  # type: ignore[union-attr]
        assert accounts.open_account(s, "real:did:privy:x", env.clock.now()).start_cents == 0
        assert accounts.open_account(s, "device:x", env.clock.now()).start_cents == 1_000_000
        s.rollback()


def test_routes_not_on_the_real_book_refuse_the_header(env: Env, owner: TestClient) -> None:
    refused = [("get", "/api/bank", None), ("post", "/api/bank/deposit", {"usd": 100}),
               ("get", "/api/stocks/account", None), ("get", "/api/stocks/real-money", None),
               ("get", "/api/stocks/mixes", None), ("get", "/api/stocks/rules", None),
               ("post", "/api/dev/test-signal", {}), ("post", "/api/admin/kill-switch", {"on": True})]
    for method, path, body in refused:
        r = owner.request(method.upper(), path, json=body)
        assert error(r) == (403, "not_on_real_money"), path
    for path in ("/api/health", "/api/me", "/api/prices", "/api/risk-levels", "/api/account", "/api/activity",
                 "/api/inbox", "/api/strategies", "/api/real-money", "/api/subscriptions", "/api/permission",
                 "/api/rules", "/api/recurring", "/api/approvals", "/api/tax-export.csv"):
        assert owner.get(path).status_code == 200, path
    assert ok(env.device_client().get("/api/bank"))  # without the header, as today


def test_the_real_book_never_fills_at_once(env: Env) -> None:
    configure()
    real(env).get("/api/me")
    with env.session() as s:
        acc = accounts.current_account(s, REAL_KEY, env.clock.now())
        accounts.free_pool(s, acc.id).cash_cents = 50_000  # as if $500 had come in
        s.commit()
        intent = TradeIntent(account_id=acc.id, pool="free", coin="BTC", side="buy", usd_cents=10_000,
                             source="manual", why="test")
        with pytest.raises(FillError) as e:
            execute_fill(s, intent, Decimal(50_000), env.clock.now(), REAL_KEY)
        assert e.value.code == "not_on_real_money"
        res = router.submit(s, intent, env.clock.now())  # a trade without its own key fails closed
        assert (res.status, res.code) == ("blocked", "no_intent_key")
        res = router.submit(s, dataclasses.replace(intent, source_id=acc.id, decision_key="k-1"), env.clock.now())
        assert (res.status, res.code) == ("blocked", "real_money_off")  # crypto isn't on: nothing is queued either
        assert s.scalar(select(func.count()).select_from(Fill)) == 0
        assert s.scalar(select(func.count()).select_from(RealSwap)) == 0
        assert accounts.free_pool(s, acc.id).cash_cents == 50_000


def test_turning_crypto_on_needs_the_words_the_config_and_the_check(env: Env) -> None:
    book = real(env)
    assert error(book.post("/api/real-money/crypto", json=ON)) == (403, "real_money_not_allowed")  # no DID yet
    configure(base_mainnet_rpc_url="")
    status = ok(book.get("/api/real-money"))
    assert status["allowed"] and not status["crypto"]["on"] and not status["crypto"]["ready"]
    assert [r["code"] for r in status["crypto"]["reasons"]] == ["config_missing"]
    assert error(book.post("/api/real-money/crypto", json=ON)) == (503, "real_money_off")
    configure()
    for confirm in (None, "real money", "REAL MONEY ", "yes"):
        assert error(book.post("/api/real-money/crypto", json={"on": True, "confirm": confirm})) == (
            400, "real_money_confirm")
    r = book.post("/api/real-money/crypto", json=ON)  # no online check on this server: stays off
    assert error(r) == (409, "real_money_not_ready") and "can't check your wallet" in r.json()["error"]["message"]
    gate.set_checker(lambda did: gate.WalletCheck((gate.Reason("signer_missing", "Osprey's key isn't on your "
                                                                                  "wallet."),)))
    r = book.post("/api/real-money/crypto", json=ON)
    assert error(r) == (409, "real_money_not_ready") and r.json()["error"]["message"] == ("Osprey's key isn't on "
                                                                                          "your wallet.")
    gate.set_checker(lambda did: gate.WalletCheck())  # no reasons but no wallet: refused too
    assert error(book.post("/api/real-money/crypto", json=ON)) == (409, "real_money_not_ready")
    with env.session() as s:
        assert s.get(RealWallet, REAL_KEY) is None
    for other in (env.privy_client(OWNER_DID), env.device_client(), env.privy_client("did:privy:someone")):
        assert error(other.post("/api/real-money/crypto", json=ON)) == (404, "not_found")
        assert ok(other.get("/api/real-money"))["crypto"] is None
    assert ok(env.device_client().get("/api/real-money")) == {"allowed": False, "crypto": None}
    save_fixture("real-crypto-off-book", ok(env.privy_client(OWNER_DID).get("/api/real-money")))


def test_on_then_off(env: Env, owner: TestClient) -> None:
    assert not ok(env.privy_client(OWNER_DID).get("/api/me"))["realMoney"]["started"]
    status = ok(owner.post("/api/real-money/crypto", json=ON))["crypto"]
    assert status["on"] and status["ready"] and status["wallet"]["address"] == ADDRESS
    assert status["wallet"]["id"] == "wallet-1"  # the person's own sends name it
    assert status["wallet"]["matchesBooks"] is None and status["activeSwaps"] == []  # not reconciled yet
    assert status["caps"] == {"maxTradeUsd": 100, "maxTotalUsd": 500, "maxDayUsd": 1000, "maxGapPct": 1.5}
    assert [c["token"] for c in status["coins"]] == ["USDC", "WETH", "cbBTC"] and status["chainId"] == 8453
    save_fixture("real-crypto", ok(owner.get("/api/real-money")))
    assert ok(owner.post("/api/real-money/crypto", json=ON))["crypto"]["on"]  # again: nothing new
    me = ok(owner.get("/api/me"))
    assert (me["limits"]["dailyLossLimitPct"], me["limits"]["weeklyLossLimitPct"]) == (10, 20)
    everywhere = {"allowed": True, "started": True, "cryptoStarted": True, "coinbase": False}
    assert me["realMoney"] == everywhere == ok(env.privy_client(OWNER_DID).get("/api/me"))["realMoney"]
    titles = [a["title"] for a in ok(owner.get("/api/activity"))]
    assert titles.count("Turned on real money for crypto") == 1 and titles.count("Limits changed") == 1
    with env.session() as s:
        row = s.get(RealWallet, REAL_KEY)
        assert row is not None and (row.wallet_id, row.policy_hash, row.changed_by) == ("wallet-1", "hash-1", "owner")
        acc = accounts.current_account(s, REAL_KEY, env.clock.now())
        s.add(swap(acc.id, "queued"))
        s.add(swap(acc.id, "working", key="k2"))
        s.commit()
    ok(owner.put("/api/me/limits", json={"dailyLossLimitPct": 5}))
    status = ok(owner.post("/api/real-money/crypto", json={"on": False}))["crypto"]
    assert not status["on"]
    with env.session() as s:
        assert sorted(sw.status for sw in s.scalars(select(RealSwap))) == ["cancelled", "working"]
    off = ok(owner.get("/api/activity"))[0]
    assert off["title"] == "Turned off real money for crypto" and "1 swap not sent yet was cancelled" in off["detail"]
    ok(owner.post("/api/real-money/crypto", json=ON))  # on again: the limits the owner set stay
    assert ok(owner.get("/api/me"))["limits"]["dailyLossLimitPct"] == 5


def test_the_admin_can_only_turn_it_off(env: Env, owner: TestClient) -> None:
    ok(owner.post("/api/real-money/crypto", json=ON))
    assert env.client.post("/api/admin/real-money/crypto/off").status_code == 401
    admin = {"Authorization": f"Bearer {ADMIN_TOKEN}"}
    assert ok(env.client.post("/api/admin/real-money/crypto/off", headers=admin)) == {"ok": True, "turnedOff": 1}
    assert ok(env.client.post("/api/admin/real-money/crypto/off", headers=admin))["turnedOff"] == 0
    assert not ok(owner.get("/api/real-money"))["crypto"]["on"]
    assert ok(owner.get("/api/inbox"))[0]["title"] == "Real money for crypto is off"
    with env.session() as s:
        assert s.get(RealWallet, REAL_KEY).changed_by == "admin"  # type: ignore[union-attr]
    assert env.client.post("/api/admin/real-money/crypto/on", headers=admin).status_code == 404


def test_a_start_without_the_config_turns_it_off_for_good(env: Env, owner: TestClient) -> None:
    ok(owner.post("/api/real-money/crypto", json=ON))
    restart(env)
    assert ok(owner.get("/api/real-money"))["crypto"]["on"]  # complete: stays on
    restart(env, privy_auth_key="")
    assert not ok(owner.get("/api/real-money"))["crypto"]["on"]
    restart(env)  # the key back: still off until the owner types REAL MONEY again
    assert not ok(owner.get("/api/real-money"))["crypto"]["on"]
    assert ok(owner.get("/api/inbox"))[0]["title"] == "Real money for crypto is off"
    gate.set_checker(wallet_found)
    assert ok(owner.post("/api/real-money/crypto", json=ON))["crypto"]["on"]
    configure(real_money_privy_did="did:privy:new-owner")  # another DID: off at once, and for good at the start
    with env.session() as s:
        assert not gate.crypto_on(s, REAL_KEY)
    restart(env, real_money_privy_did="did:privy:new-owner")
    with env.session() as s:
        row = s.get(RealWallet, REAL_KEY)
        assert row is not None and not row.crypto_on and row.changed_by == "start"


def test_demo_is_untouched_by_the_real_book(env: Env, owner: TestClient) -> None:
    demo = env.privy_client(OWNER_DID)
    before = ok(demo.get("/api/account"))
    ok(demo.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 100}))
    ok(owner.post("/api/real-money/crypto", json=ON))
    ok(owner.post("/api/real-money/crypto", json={"on": False}))
    after = ok(demo.get("/api/account"))
    assert before["startUsd"] == after["startUsd"] == 10_000 and after["totalValueUsd"] > 9_000
    assert [a["title"] for a in ok(demo.get("/api/activity"))] == ["Bought $100.00 of BTC"]
    assert ok(demo.get("/api/me"))["limits"]["dailyLossLimitPct"] is None
    assert all(a["kind"] != "trade" for a in ok(owner.get("/api/activity")))
    with env.session() as s:
        assert s.scalar(select(func.count()).select_from(LedgerEntry).where(
            LedgerEntry.user_key == "privy:" + OWNER_DID, LedgerEntry.kind == "real_money")) == 0


def test_waiting_cash_counts_real_sells_in_flight_at_the_worst_case(env: Env, owner: TestClient) -> None:
    owner.get("/api/me")
    user = env.device_client()
    user.get("/api/me")
    with env.session() as s:
        acc = accounts.current_account(s, REAL_KEY, env.clock.now())
        s.add(swap(acc.id, "queued", side="sell", qty_e12=10**10))  # 0.01 BTC at $50,000: $500
        s.add(swap(acc.id, "working", side="sell", qty_e12=10**10, done_e12=5 * 10**9, key="k2"))  # half left: $250
        s.add(swap(acc.id, "confirmed", side="sell", qty_e12=10**10, key="k3"))
        s.commit()
        assert accounts.waiting_cash_cents(s, acc.id, "free") == 73_875  # $750 less 1.5%
        assert accounts.waiting_cash_cents(s, acc.id, "another-pool") == 0
        demo = s.scalars(select(Account).where(Account.user_key.like("device:%"))).one()
        assert accounts.waiting_cash_cents(s, demo.id, "free") == 0


def test_the_sign_log_is_append_only(env: Env) -> None:
    with env.session() as s:
        row = RealSignLog(at=env.clock.now(), user_key=REAL_KEY, swap_id="swap-1", step="swap", nonce=0,
                          chain_id=8453, to="0x9008D19f58AAbD9eD0D60971565AA8510560ab41", selector="eip712",
                          data_sha256="0" * 64, idempotency_key="swap-1:0:swap:0", outcome="requested")
        s.add(row)
        s.commit()
        row.outcome = "sent"
        with pytest.raises(AppendOnlyError):
            s.commit()
        s.rollback()
        s.delete(s.get(RealSignLog, row.seq))
        with pytest.raises(AppendOnlyError):
            s.commit()


def test_no_secret_shows_anywhere(env: Env, owner: TestClient, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    answers = [owner.get("/api/real-money").text, owner.post("/api/real-money/crypto", json=ON).text,
               owner.get("/api/me").text, owner.get("/api/activity").text]
    configure(base_mainnet_rpc_url="")
    answers.append(owner.post("/api/real-money/crypto", json={"on": False}).text)
    answers.append(owner.post("/api/real-money/crypto", json=ON).text)
    restart(env)
    for text in [*answers, caplog.text, repr(get_settings())]:
        for secret in SECRETS.values():
            assert secret not in text
        assert "RPCKEY" not in text
    assert logging.getLogger("httpx").getEffectiveLevel() == logging.WARNING


# --- helpers ---

def swap(account_id: str, status: str, side: str = "buy", qty_e12: int = 0, done_e12: int = 0,
         key: str = "k1") -> RealSwap:
    t = get_clock().now()
    return RealSwap(user_key=REAL_KEY, account_id=account_id, pool_key="free", intent_key=key, source="manual",
                    mode="now", coin="BTC", side=side, usd_cents=10_000, qty_e12=qty_e12, done_e12=done_e12,
                    deadline=t, status=status, created_at=t, updated_at=t)


def restart(env: Env, **changes: Any) -> None:
    """The API starts again on the same database, as re-running the install does, with the real-money config changed
    by `changes`.
    The online check isn't set again (a new start)."""
    create_app(dataclasses.replace(get_settings(), **{**CONFIG, **changes}), env.clock, env.feed, env.privy.jwks,
               stock_market=env.alpaca, stock_broker=env.alpaca, oauth=env.oauth)
    env.prices.refresh_quotes(env.clock.now())
