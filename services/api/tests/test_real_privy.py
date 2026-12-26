"""Real money for crypto: Osprey's Privy client (realcrypto/privy.py), its policy (policy.py) and the online check
(check.py), against FakePrivyApi, FakeChain and FakeCow. No network.

- The RFC 8785 canonical JSON matches a vector made with the `canonicalize` npm package in node_modules (the one
  Privy's own SDK uses), and the authorization signature verifies with Osprey's public key.
- One transaction per idempotency key, whatever is lost on the way; refusals are never tried again.
- The policy lets Osprey's key sign only orders that pay the wallet itself, and approve only CoW's relayer, whatever
  else is asked; the online check passes only for the person's own wallet with Osprey's key under exactly that policy.
- No secret in errors, logs or reprs; only privy.py (and config.py, which reads .env) touches PRIVY_AUTH_KEY.
"""

import base64
import copy
import dataclasses
import json
import logging
import re
from collections.abc import Callable, Iterator
from datetime import date
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec, ed25519
from fakes_real import (
    ATTACKER,
    AUTH_KEY_ID,
    OWNER_DID,
    POLICY_OWNER_ID,
    PRICES,
    PRIVY_APP_ID,
    PRIVY_SECRET,
    RELAYER,
    RPC_URL,
    SETTLEMENT,
    USDBC,
    USER_QUORUM_ID,
    WALLET,
    WALLET_ID,
    FakeChain,
    FakeCow,
    FakePrivyApi,
    call,
    digest712,
    new_auth_key,
)

from osprey_api.config import Settings, get_settings, set_settings
from osprey_api.realcrypto import calldata as cd
from osprey_api.realcrypto import check, cow, gate, policy
from osprey_api.realcrypto import privy as pv
from osprey_api.realcrypto.coins import REAL_COINS, by_coin, is_tradable

SRC = Path(__file__).resolve().parents[1] / "src" / "osprey_api"
USDC, ETH, BTC = REAL_COINS[:3]
CBBTC = BTC.address
TODAY = date(2026, 12, 26)
LATER = 1_800_000_000  # when the orders here end

# Made with the repo's own `canonicalize` 2.1.0 (node_modules/canonicalize; Privy's SDK uses it):
#   node -e 'const c=require("canonicalize"); const input=<VECTOR_IN>; process.stdout.write(c(input))'
# The input has a real request's shape plus keys and strings that differ between naive JSON and RFC 8785: key order by
# UTF-16 code units (an emoji key before a BMP key above the surrogates), escapes, control characters, U+2028.
VECTOR_IN = '{"version":1,"method":"POST","url":"https://api.privy.io/v1/wallets/wallet-1/rpc","headers":{"privy-idempotency-key":"swap-7:1:swap:0","privy-app-id":"app-1"},"body":{"method":"eth_sendTransaction","caip2":"eip155:8453","chain_type":"ethereum","reference_id":"swap-7:1:swap:0","params":{"transaction":{"to":"0x0000000000001fF3684f28c67538d4D072C22734","data":"0xabcdef","value":0,"chain_id":8453,"nonce":12}}},"odd":{"9":"nine","10":"ten","b":[true,false,null,-1,0,9007199254740991,[],{}],"a":"quote \\" backslash \\\\ slash / tab \\t newline \\n cr \\r bs \\b ff \\f nul \\u0000 us \\u001f del \x7f","\xe9":"caf\xe9 \u20ac","\u20ac":"euro key","\U0001f600":"astral key (sorts by UTF-16 units)","\ufb33":"a BMP key above the surrogates","Z":"upper","z":"lower","":"empty key","line":"sep \u2028 and \u2029"}}'  # noqa: E501
VECTOR_OUT = '{"body":{"caip2":"eip155:8453","chain_type":"ethereum","method":"eth_sendTransaction","params":{"transaction":{"chain_id":8453,"data":"0xabcdef","nonce":12,"to":"0x0000000000001fF3684f28c67538d4D072C22734","value":0}},"reference_id":"swap-7:1:swap:0"},"headers":{"privy-app-id":"app-1","privy-idempotency-key":"swap-7:1:swap:0"},"method":"POST","odd":{"":"empty key","10":"ten","9":"nine","Z":"upper","a":"quote \\" backslash \\\\ slash / tab \\t newline \\n cr \\r bs \\b ff \\f nul \\u0000 us \\u001f del \x7f","b":[true,false,null,-1,0,9007199254740991,[],{}],"line":"sep \u2028 and \u2029","z":"lower","\xe9":"caf\xe9 \u20ac","\u20ac":"euro key","\U0001f600":"astral key (sorts by UTF-16 units)","\ufb33":"a BMP key above the surrogates"},"url":"https://api.privy.io/v1/wallets/wallet-1/rpc","version":1}'  # noqa: E501


@pytest.fixture(autouse=True)
def _settings() -> Iterator[None]:
    before = get_settings()
    set_settings(Settings())
    yield
    set_settings(before)
    gate.set_checker(None)


def configure(fake: FakePrivyApi, **changes: Any) -> None:
    """The box's .env for real money for crypto, with the fake's key and `changes`."""
    set_settings(dataclasses.replace(get_settings(), **{
        "privy_app_id": PRIVY_APP_ID, "privy_app_secret": PRIVY_SECRET, "privy_auth_key": fake.auth_key,
        "privy_auth_key_id": AUTH_KEY_ID, "privy_policy_owner_id": POLICY_OWNER_ID, "privy_policy_id": "policy-x",
        "real_money_privy_did": OWNER_DID, "base_mainnet_rpc_url": RPC_URL, **changes}))


def with_policy(fake: FakePrivyApi, signer: bool = True) -> str:
    """Osprey's policy made in the fake Privy (as privy-policy.sh does), set as PRIVY_POLICY_ID, and Osprey's key on
    the owner's wallet with it (as the app does when the owner turns crypto on)."""
    configure(fake)
    policy_id = policy.create(fake.privy(auth_key=""), POLICY_OWNER_ID, TODAY)
    configure(fake, privy_policy_id=policy_id)
    if signer:
        fake.add_signer(policy_ids=[policy_id])
    return policy_id


def buy(usdc: int = 100_000_000, **changes: Any) -> cow.Order:
    return dataclasses.replace(cow.Order(USDC, BTC, usdc, 1, WALLET, LATER), **changes)


def sell(amount: int = 200_000, **changes: Any) -> cow.Order:
    return dataclasses.replace(cow.Order(BTC, USDC, amount, 1, WALLET, LATER), **changes)


def approve(token: str, amount: int = cd.UNLIMITED, spender: str = RELAYER) -> cd.Tx:
    return cd.Tx(token, call("approve(address,uint256)", spender, amount))


def sign(client: pv.Privy, order: cow.Order, key: str = "swap-1:0:order:0") -> str:
    return client.sign_order(WALLET_ID, order.typed_data(), key=key)


def send(client: pv.Privy, tx: cd.Tx, key: str = "swap-1:0:approve:0") -> None:
    client.send_transaction(WALLET_ID, tx, key=key)


def refused(ask: Callable[[], object]) -> str:
    with pytest.raises(pv.PrivyError) as e:
        ask()
    return e.value.code


# --- canonical JSON and the signature ---

def test_the_canonical_json_matches_the_canonicalize_npm_package() -> None:
    assert pv.canonical_json(json.loads(VECTOR_IN)).decode("utf-8") == VECTOR_OUT
    assert pv.canonical_json({"b": 1, "a": [{"d": None, "c": "x"}]}) == b'{"a":[{"c":"x","d":null}],"b":1}'
    for bad in (1.5, 2**53, {1: "x"}, b"bytes"):
        with pytest.raises(ValueError):
            pv.canonical_json({"v": bad})


def test_what_osprey_s_key_signs_and_that_it_covers_the_request() -> None:
    chain = FakeChain()
    chain.fund(WALLET, "USDC", 10**6)
    fake = FakePrivyApi(chain)
    fake.add_signer(policy_ids=[])  # no policy: the fake lets anything through, so the signature is what's tested
    order = buy()
    signature = sign(fake.privy(), order, key="swap-9:0:order:0")
    method, path, body = fake.requests[-1]
    assert (method, path) == ("POST", f"/v1/wallets/{WALLET_ID}/rpc")
    assert body == {"chain_type": "ethereum", "method": "eth_signTypedData_v4",
                    "params": {"typed_data": order.typed_data()}}
    assert fake.signed[signature] == (WALLET, order.digest()) == (WALLET, digest712(order.typed_data()))
    assert fake.sent == []  # a signature: nothing is sent anywhere
    send(fake.privy(), approve(CBBTC), key="swap-9:0:approve:0")
    method, path, body = fake.requests[-1]
    # The network fee comes out of the wallet's USDC ("user pays"): it needs no ETH.
    assert (method, path) == ("POST", f"/v1/wallets/{WALLET_ID}/rpc")
    assert body == {"chain_type": "ethereum", "method": "eth_sendTransaction", "caip2": "eip155:8453", "sponsor": True,
                    "sponsor_options": {"asset": "usdc"}, "params": {"transaction": {
                        "to": CBBTC, "data": approve(CBBTC).data_hex, "value": 0, "chain_id": 8453}}}
    payload = pv.signature_payload("POST", f"https://api.privy.io/v1/wallets/{WALLET_ID}/rpc", body, PRIVY_APP_ID,
                                   "swap-9:0:approve:0")
    made = pv.sign(pv.load_key(fake.auth_key), payload)
    assert pv.verify(fake.public_key, payload, made)
    assert not pv.verify(fake.public_key, {**payload, "body": {**body, "caip2": "eip155:1"}}, made)
    assert not pv.verify(new_auth_key()[1], payload, made)
    # Another key, or no key, gets nothing signed: Privy refuses, nothing is sent.
    assert refused(lambda: sign(fake.privy(auth_key=new_auth_key()[0]), order, key="k-2")) == "rejected"
    assert refused(lambda: send(fake.privy(auth_key=""), approve(CBBTC), key="k-3")) == "bad_key"
    assert len(fake.sent) == len(fake.signed) == 1


def test_a_signature_that_isnt_one_is_refused() -> None:
    fake = FakePrivyApi()
    with_policy(fake)
    for i, data in enumerate(({"signature": "0x12"}, {"signature": None}, {})):
        fake.replies[f"k-{i}"] = (200, {"data": data})  # Privy's answer to this key
        assert refused(lambda i=i: sign(fake.privy(), buy(), key=f"k-{i}")) == "bad_answer"  # type: ignore[misc]


def test_osprey_reads_the_key_as_privy_shows_it_and_nothing_else() -> None:
    text, public = new_auth_key()
    der = base64.b64decode(text.removeprefix("wallet-auth:"))
    pem = serialization.load_der_private_key(der, None).private_bytes(  # type: ignore[union-attr]
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
    for form in (text, text.removeprefix("wallet-auth:"), f"  {text}\n", pem):
        assert pv.load_key(form).public_key().public_numbers() == public.public_numbers()
    k1 = ec.generate_private_key(ec.SECP256K1()).private_bytes(
        serialization.Encoding.DER, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    ed = ed25519.Ed25519PrivateKey.generate().private_bytes(
        serialization.Encoding.DER, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    for bad in ("", "wallet-auth:", "wallet-auth:not base64!", text[:40],
                "wallet-auth:" + base64.b64encode(k1).decode(), base64.b64encode(ed).decode()):
        with pytest.raises(pv.PrivyError) as e:
            pv.load_key(bad)
        assert e.value.code == "bad_key" and (not bad or bad not in e.value.message)
    assert pv.Privy(PRIVY_APP_ID, PRIVY_SECRET, "wallet-auth:junk").key_problem() is not None
    assert pv.Privy(PRIVY_APP_ID, PRIVY_SECRET, text).key_problem() is None


# --- one transaction per idempotency key ---

def test_a_lost_answer_is_asked_again_with_the_same_key_and_sends_once() -> None:
    chain = FakeChain()
    chain.fund(WALLET, "USDC", 10**6)
    fake = FakePrivyApi(chain)
    with_policy(fake)
    for n, fail in enumerate((["lost"], ["500"], ["lost", "timeout"], ["connect", "429"])):
        fake.fail_next = list(fail)
        send(fake.privy(), approve(CBBTC), key=f"swap-{n}:0:approve:0")
        tries = fake.rpc_requests()[-len(fail) - 1:]
        assert len(tries) == len(fail) + 1 and all(t == tries[0] for t in tries)  # the identical request
        assert len(fake.sent) == len(chain.mempool) == n + 1  # one each, however many tries
    fake.fail_next = ["lost", "500"]
    assert sign(fake.privy(), buy(), key="swap-9:0:order:0") in fake.signed and len(fake.signed) == 1


def test_no_clear_answer_says_it_may_have_been_sent() -> None:
    fake = FakePrivyApi()
    with_policy(fake)
    for fail, code, maybe, tries in ((["timeout"] * 3, "timeout", True, 3), (["connect"] * 3, "unavailable", False, 3),
                                     (["lost", "connect", "connect"], "timeout", True, 3),
                                     (["429"] * 3, "unavailable", False, 3)):
        before = len(fake.rpc_requests())
        fake.fail_next = list(fail)
        with pytest.raises(pv.PrivyError) as e:
            send(fake.privy(), approve(USDC.address), key=f"k-{before}")
        assert (e.value.code, e.value.maybe_sent, len(fake.rpc_requests()) - before) == (code, maybe, tries)
    assert len(fake.sent) == 1  # the 'lost' one went through; Osprey reads on the chain whether it did


def test_a_refusal_is_never_tried_again_and_nothing_is_sent() -> None:
    fake = FakePrivyApi()
    with_policy(fake)
    privy = fake.privy()
    assert refused(lambda: send(privy, approve(CBBTC, spender=ATTACKER))) == "policy_denied"
    assert refused(lambda: sign(privy, buy(wallet=ATTACKER))) == "policy_denied"
    assert len(fake.rpc_requests()) == 2
    fake.wallets[WALLET_ID]["additional_signers"] = []  # the person removed Osprey's key
    assert refused(lambda: send(privy, approve(CBBTC), key="k-2")) == "rejected"
    assert refused(lambda: send(privy, cd.Tx(CBBTC, b"", value=1), key="k-3")) == "rejected"  # never ETH
    assert refused(lambda: sign(privy, buy(), key="not a key!")) == "rejected"
    assert len(fake.rpc_requests()) == 3 and fake.sent == [] and fake.signed == {}


# --- reads ---

def test_the_owners_wallet_and_signers_come_from_privys_server() -> None:
    fake = FakePrivyApi()
    privy = fake.privy()
    assert privy.embedded_wallet(OWNER_DID) == pv.EmbeddedWallet(WALLET_ID, WALLET)
    assert privy.embedded_wallet("did:privy:nobody") is None
    fake.users[OWNER_DID] = fake.make_user(OWNER_DID, None, WALLET)
    assert privy.embedded_wallet(OWNER_DID) == pv.EmbeddedWallet(None, WALLET)
    fake.add_signer(policy_ids=["policy-1"])
    w = privy.wallet(WALLET_ID)
    assert (w.address, w.owner_id, w.signer(AUTH_KEY_ID)) == (WALLET, USER_QUORUM_ID,
                                                              pv.Signer(AUTH_KEY_ID, ("policy-1",)))
    fake.wallets[WALLET_ID]["additional_signers"] = [{"signer_id": 5}]
    with pytest.raises(pv.PrivyError) as e:
        privy.wallet(WALLET_ID)
    assert e.value.code == "bad_answer"
    for bad in ("../users", "wallet 1", ""):
        with pytest.raises(pv.PrivyError):
            privy.wallet(bad)
    with pytest.raises(pv.PrivyError):
        privy.embedded_wallet("did:privy:x/../../v1/wallets")
    assert all(".." not in p for _, p, _ in fake.requests)


# --- the policy ---

def test_the_policy_lets_osprey_s_key_do_three_things() -> None:
    fake = FakePrivyApi()
    with_policy(fake)
    made = next(iter(fake.policies.values()))
    assert [(r["name"], r["method"], r["action"]) for r in made["rules"]] == [
        ("Buy with USDC", "eth_signTypedData_v4", "ALLOW"), ("Sell for USDC", "eth_signTypedData_v4", "ALLOW"),
        ("Approve CoW's relayer", "eth_sendTransaction", "ALLOW")]
    assert policy.buy_limit() == 110_000_000  # the $100 cap and 10%
    privy, n = fake.privy(), iter(range(100))
    sol = by_coin("SOL")  # on the list, not traded: never bought, but whoever holds it can sell it
    assert sol is not None and not is_tradable("SOL")
    for order in (buy(), buy(110_000_000), buy(buy=ETH), sell(), sell(10**12), sell(sell=ETH, sell_amount=10**24),
                  sell(sell=sol)):
        sign(privy, order, key=f"k-{next(n)}")  # a sell has no limit: a stop-loss sells everything
    for token in (USDC, ETH, BTC, sol):
        send(privy, cd.approve_tx(token.address), key=f"k-{next(n)}")
    assert len(fake.signed) == 7 and len(fake.sent) == 4


def test_the_policy_refuses_every_other_order() -> None:
    fake = FakePrivyApi()
    with_policy(fake)
    privy, n = fake.privy(), iter(range(100))
    sol = by_coin("SOL")
    assert sol is not None and not is_tradable("SOL")
    unknown = dataclasses.replace(sol, address=ATTACKER)
    for order in (buy(110_000_001), buy(wallet=ATTACKER), sell(wallet=ATTACKER), buy(buy=sol), sell(sell=unknown),
                  sell(buy=ETH), buy(buy=USDC), sell(sell=USDC, sell_amount=110_000_001)):
        assert refused(lambda o=order: sign(privy, o, key=f"k-{next(n)}")) == "policy_denied", order  # type: ignore[misc]

    def with_change(where: str, field: str, value: Any) -> dict[str, Any]:
        data = copy.deepcopy(buy().typed_data())
        (data if where == "" else data[where])[field] = value
        return data

    renamed = {k: [{**f, "name": "to"} if f["name"] == "receiver" else f for f in v] for k, v in cow.TYPES.items()}
    changes = [("message", "receiver", "0x" + "00" * 20), ("message", "receiver", cd.checksum(ATTACKER)),
               ("message", "feeAmount", "1"), ("message", "appData", "0x" + "00" * 32),
               ("message", "buyTokenBalance", "internal"), ("message", "buyToken", cd.checksum(ATTACKER)),
               ("domain", "chainId", 1), ("domain", "chainId", 84532), ("domain", "verifyingContract", ATTACKER),
               ("", "types", renamed), ("", "primary_type", "Permit")]
    for where, field, value in changes:
        data = with_change(where, field, value)
        assert refused(lambda d=data: privy.sign_order(WALLET_ID, d, key=f"k-{next(n)}")) == "policy_denied", (  # type: ignore[misc]
            field, value)
    assert fake.signed == {}


def test_the_policy_refuses_every_other_transaction_and_method() -> None:
    fake = FakePrivyApi()
    policy_id = with_policy(fake)
    privy, n = fake.privy(), iter(range(100))
    for tx in (approve(CBBTC, spender=ATTACKER), approve(CBBTC, 0, spender=ATTACKER), approve(USDBC),
               approve(SETTLEMENT), cd.Tx(CBBTC, call("transfer(address,uint256)", ATTACKER, 1)),
               cd.Tx(CBBTC, b""), cd.Tx(ATTACKER, approve(CBBTC).data)):
        assert refused(lambda t=tx: send(privy, t, key=f"k-{next(n)}")) == "policy_denied", tx  # type: ignore[misc]
    assert fake.sent == []
    base = {"to": CBBTC, "data": approve(CBBTC).data_hex, "value": 0, "chain_id": 8453}

    def allowed(method: str = "eth_sendTransaction", **change: Any) -> bool:
        return fake.allows(fake.policies[policy_id], {"method": method, "params": {"transaction": base | change}},
                           cd.checksum(WALLET))

    assert allowed()
    assert not any((allowed(value=1), allowed(chain_id=1), allowed(chain_id=84532), allowed("eth_signTransaction"),
                    allowed("personal_sign"), allowed("eth_sign7702Authorization"), allowed("exportPrivateKey")))


def test_every_real_coin_fits_the_policy() -> None:
    fake = FakePrivyApi()
    every = [c.coin for c in REAL_COINS if c.coin != "USDC"]
    configure(fake, real_money_crypto_coins=",".join(every))
    policy_id = policy.create(fake.privy(auth_key=""), POLICY_OWNER_ID, TODAY)
    configure(fake, privy_policy_id=policy_id, real_money_crypto_coins=",".join(every))
    fake.add_signer(policy_ids=[policy_id])
    info, privy = fake.privy().policy(policy_id), fake.privy()
    assert len(info.rules) == 3 and policy.problems(info) == []
    assert all(len(r["name"]) < 50 for r in info.rules) and len(info.name) <= 100  # Privy's limits
    for c in REAL_COINS[1:]:
        sign(privy, buy(buy=c), key=f"b-{c.coin}")
        sign(privy, sell(sell=c), key=f"s-{c.coin}")
        send(privy, cd.approve_tx(c.address), key=f"a-{c.coin}")


def test_the_policy_must_be_exactly_osprey_s_for_the_coins_and_the_cap_now() -> None:
    fake = FakePrivyApi()
    policy_id = with_policy(fake)
    info = fake.privy().policy(policy_id)
    assert policy.problems(info) == []

    def codes(**change: Any) -> list[str]:
        return [r.code for r in policy.problems(dataclasses.replace(info, **change))]

    def rewritten(old: str, new: str) -> list[dict[str, Any]]:
        text = json.dumps(info.rules)
        assert old in text, old
        made: list[dict[str, Any]] = json.loads(text.replace(old, new))
        return made

    # Privy reordering rules and conditions or changing address case doesn't matter; anything that decides does.
    shuffled = dataclasses.replace(info, rules=[{**r, "id": "other", "conditions": [
        {**c, "value": [v.upper() for v in c["value"]] if isinstance(c["value"], list) else c["value"]}
        for c in reversed(r["conditions"])]} for r in reversed(info.rules)])
    assert policy.problems(shuffled) == [] and policy.rules_hash(shuffled) == policy.rules_hash(info)
    looser = [rewritten('"110000000"', '"990000000"'), rewritten("{{wallet.address}}", cd.checksum(ATTACKER)),
              rewritten(cd.RELAYER, cd.checksum(ATTACKER)), rewritten('"name": "receiver"', '"name": "receiver2"'),
              rewritten('"lte", "value": "0"', '"gte", "value": "0"'), rewritten('"8453"', '"1"'),
              [*info.rules, {"name": "x", "method": "*", "action": "ALLOW", "conditions": []}], info.rules[1:],
              [{**r, "conditions": r["conditions"][1:]} for r in info.rules]]
    for changed in looser:
        assert codes(rules=changed) == ["policy_rules"]
        assert policy.rules_hash(dataclasses.replace(info, rules=changed)) != policy.rules_hash(info)
    assert codes(name="Mine") == ["policy_rules"]
    for owner in (None, PRIVY_APP_ID, AUTH_KEY_ID, "someone-else"):
        assert codes(owner_id=owner) == ["policy_owner"]
    for change in ({"real_money_crypto_max_trade_usd": 200.0}, {"real_money_crypto_coins": "BTC"}):
        configure(fake, privy_policy_id=policy_id, **change)
        assert [r.message for r in policy.problems(info)] == [
            "Osprey's Privy policy doesn't match the coins and the cap now. Make a new one with privy-policy.sh, then "
            "turn crypto off and on."]
        configure(fake, real_money_crypto_max_trade_usd=100.0, real_money_crypto_coins="BTC,ETH")


def test_the_policy_cli_makes_it_with_the_app_secret_only() -> None:
    fake = FakePrivyApi()
    configure(fake, privy_auth_key="", privy_policy_id="", real_money_crypto_coins="BTC,ETH")
    out: list[str] = []
    assert policy.main(["plan"], fake.privy(auth_key=""), out.append) == 0
    assert out == ["Buy ETH, BTC, with at most 110 USDC an order",
                   "Sell any of the 35 coins on Osprey's list, only for USDC",
                   "Every order pays only the wallet it came from",
                   f"Approve only CoW Protocol's relayer ({cd.RELAYER})"]
    out.clear()
    assert policy.main(["show"], fake.privy(auth_key=""), out.append) == 0
    shown = json.loads(out[0])
    assert shown["policy"]["owner_id"] == POLICY_OWNER_ID and shown["policy"]["rules"] == policy.rules()
    assert fake.requests == []
    out.clear()
    assert policy.main(["create"], fake.privy(auth_key=""), out.append) == 0
    made = fake.policies[out[-1].removeprefix("PRIVY_POLICY_ID=")]
    assert made["owner_id"] == POLICY_OWNER_ID and made["name"].startswith("Osprey real crypto ")
    assert [(m, p) for m, p, _ in fake.requests] == [("POST", "/v1/policies")]  # the policy alone, nothing signed
    for bad in ({"privy_policy_owner_id": ""}, {"privy_policy_owner_id": AUTH_KEY_ID},
                {"privy_policy_owner_id": PRIVY_APP_ID}, {"real_money_crypto_max_trade_usd": 0.0}):
        configure(fake, privy_auth_key="", **bad)
        out.clear()
        assert policy.main(["create"], fake.privy(auth_key=""), out.append) == 2, bad
        assert out[0].startswith("Stopped:")
        configure(fake, real_money_crypto_max_trade_usd=100.0)
    configure(fake, privy_auth_key="")
    fake.fail_next = ["connect"]
    out.clear()
    assert policy.main(["create"], fake.privy(auth_key=""), out.append) == 1
    assert out[-1] == "Stopped: Privy can't be reached right now. Nothing is used until PRIVY_POLICY_ID is set."
    assert policy.main(["delete"], fake.privy(auth_key=""), out.append) == 2
    assert len(fake.policies) == 1


# --- the online check and the smoke test ---

def test_the_online_check_passes_only_with_the_persons_own_wallet_osprey_s_key_and_its_policy() -> None:
    chain, fake = FakeChain(), FakePrivyApi()
    policy_id = with_policy(fake, signer=False)

    def codes(privy: pv.Privy | None = None) -> list[str]:
        return [r.code for r in check.wallet_check(privy or fake.privy(), chain.client(), OWNER_DID).reasons]

    assert codes() == ["no_signer"]  # before the person turns it on
    fake.add_signer(policy_ids=[])
    assert codes() == ["wrong_policy"]
    fake.add_signer(policy_ids=[policy_id, "another"])
    assert codes() == ["wrong_policy"]
    fake.add_signer(policy_ids=[policy_id])
    found = check.wallet_check(fake.privy(), chain.client(), OWNER_DID)
    assert found == gate.WalletCheck((), WALLET_ID, WALLET, policy.rules_hash(fake.privy().policy(policy_id)))
    for owner in (None, AUTH_KEY_ID, POLICY_OWNER_ID, PRIVY_APP_ID):
        fake.wallets[WALLET_ID]["owner_id"] = owner
        assert codes() == ["wallet_owner"], owner
    fake.wallets[WALLET_ID]["owner_id"] = USER_QUORUM_ID
    fake.policies[policy_id]["owner_id"] = None
    assert codes() == ["policy_owner"]
    fake.policies[policy_id]["owner_id"] = POLICY_OWNER_ID
    assert codes(fake.privy(auth_key="wallet-auth:junk")) == ["bad_key"]
    fake.fail_next = ["connect"]
    assert codes() == ["signer_offline"]
    stale = fake.privy()
    fake.secret = "rotated"  # the app secret on the box is old
    assert codes(stale) == ["privy_refused"]
    fake.secret = PRIVY_SECRET
    fake.users[OWNER_DID] = fake.make_user(OWNER_DID, None, WALLET)
    assert codes() == ["no_wallet"]
    del fake.users[OWNER_DID]
    assert codes() == ["no_wallet"]
    fake.users[OWNER_DID] = fake.make_user(OWNER_DID, WALLET_ID, WALLET)
    chain.chain_id = 1
    assert check.wallet_check(fake.privy(), chain.client(), OWNER_DID).reasons[0].code == "wrong_chain"
    chain.chain_id = 8453
    chain.symbols[CBBTC.lower()] = "cbBTX"
    assert codes() == ["coin_check"]
    chain.symbols[CBBTC.lower()] = "cbBTC"
    chain.relayer = ATTACKER
    assert codes() == ["exchange_check"]


def test_the_owner_turns_it_on_through_the_real_check(env: Any) -> None:
    from test_real_gate import ON, ok, real  # the real book's helpers

    chain, fake = FakeChain(), FakePrivyApi()
    policy_id = with_policy(fake)
    gate.set_checker(check.checker(fake.privy(), chain.client()))
    owner = real(env)
    crypto = ok(owner.post("/api/real-money/crypto", json=ON))["crypto"]
    assert crypto["on"] and crypto["wallet"]["address"] == WALLET
    assert fake.rpc_requests() == []  # turning on signs nothing
    ok(owner.post("/api/real-money/crypto", json={"on": False}))
    fake.wallets[WALLET_ID]["additional_signers"] = []
    r = owner.post("/api/real-money/crypto", json=ON)
    assert (r.status_code, r.json()["error"]["code"]) == (409, "real_money_not_ready")
    assert "Osprey's key isn't on your wallet yet" in r.json()["error"]["message"]
    assert policy_id not in r.text and PRIVY_SECRET not in r.text


def test_create_app_sets_the_real_check_only_when_the_config_is_complete(env: Any) -> None:
    from osprey_api.main import create_app

    fake = FakePrivyApi()
    configure(fake)
    create_app(get_settings(), env.clock, env.feed, env.privy.jwks)
    assert gate._checker is not None  # nothing is asked of Privy or the chain until the owner turns it on
    configure(fake, privy_policy_id="")
    create_app(get_settings(), env.clock, env.feed, env.privy.jwks)
    assert gate._checker is None


def test_the_smoke_test_ends_with_two_requests_the_policy_refuses() -> None:
    chain, fake = FakeChain(), FakePrivyApi()
    exchange = FakeCow(chain)
    with_policy(fake, signer=False)
    out: list[str] = []

    def run() -> bool:
        out.clear()
        return check.run(fake.privy(), chain.client(), exchange.client(), lambda c: Decimal(PRICES[c]), OWNER_DID,
                         out.append)

    assert run()  # before turning on: the refusals are skipped, nothing failed
    assert out[-1].startswith("SKIP Policy refusals") and fake.rpc_requests() == []
    assert any(line.startswith("SKIP Privy: Osprey's key isn't on your wallet yet") for line in out)
    fake.add_signer(policy_ids=[next(iter(fake.policies))])
    assert run(), out
    assert out[-2:] == ["OK   An order that pays someone else: Privy's policy refused it, as it should.",
                        "OK   An approval of someone else: Privy's policy refused it, as it should."]
    assert [line[:4] for line in out] == ["OK  "] * len(out)
    assert f"OK   CoW Protocol: its settlement contract {cd.SETTLEMENT} checks out" in out
    assert "OK   CoW price: ETH +0.00% from Coinbase" in out
    # What the policy must refuse is harmless if it isn't: an order long over, an approval of 0 to nobody.
    order, approval = fake.rpc_requests()
    message = order["params"]["typed_data"]["message"]
    assert message["validTo"] == 1 and message["sellAmount"] == "1" and message["receiver"] != cd.checksum(WALLET)
    assert int(approval["params"]["transaction"]["data"][-64:], 16) == 0 and fake.sent == []
    # An empty wallet: Privy looks at the fee before the policy, so that one isn't proven yet. No fee token set: failed.
    fake.chain = chain
    assert run() and out[-1].startswith("SKIP An approval of someone else: it needs a little USDC in the wallet.")
    fake.fee_token = False
    assert not run() and "fee_not_set" in out[-1] and "for gas" not in out[-1]  # Osprey's words, never Privy's
    fake.fee_token = True
    chain.fund(WALLET, "USDC", 1)
    assert run() and out[-1] == "OK   An approval of someone else: Privy's policy refused it, as it should."
    fake.chain = None
    fake.add_signer(policy_ids=[])  # a signer without the policy: the probes go through, and say so
    assert [(good, text[:6]) for _, good, text in check.probes(fake.privy(), WALLET_ID)] == [(False, "DANGER")] * 2
    assert not run() and any(line.startswith("FAIL Privy: Osprey's key is on your wallet without") for line in out)
    exchange.offline = True
    assert not run() and "FAIL CoW price: The exchange on Base can't be reached right now." in out
    chain.offline = True
    assert not run() and out[0] == "FAIL Base mainnet: The Base network can't be reached right now."


# --- secrets ---

def test_no_secret_in_errors_logs_or_reprs(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    chain, fake = FakeChain(), FakePrivyApi()
    with_policy(fake)
    privy = fake.privy()
    messages = [repr(privy), repr(get_settings())]
    for fail in ("timeout", "connect", "lost", "500", "429"):
        fake.fail_next = [fail] * 3
        try:
            send(privy, approve(CBBTC), key=f"k-{fail}")
        except pv.PrivyError as e:
            messages += [str(e), repr(e), e.message]
    for ask in (lambda: send(privy, approve(CBBTC, spender=ATTACKER), key="k-a"),
                lambda: sign(privy, buy(wallet=ATTACKER), key="k-b")):
        try:
            ask()
        except pv.PrivyError as e:
            messages.append(str(e))
    fake.fail_next = ["connect"]
    messages += [r.message for r in check.wallet_check(privy, chain.client(), OWNER_DID).reasons]
    basic = base64.b64encode(f"{PRIVY_APP_ID}:{PRIVY_SECRET}".encode()).decode()
    secrets = [PRIVY_SECRET, fake.auth_key, fake.auth_key.removeprefix("wallet-auth:")[:40], basic, OWNER_DID,
               "api.privy.io", "RPCKEY"]
    for text in [*messages, caplog.text]:
        for secret in secrets:
            assert secret not in text, secret


def test_only_privy_py_reads_osprey_s_signing_key() -> None:
    readers = sorted(str(p.relative_to(SRC)) for p in SRC.rglob("*.py")
                     if re.search(r"privy_auth_key\b|PRIVY_AUTH_KEY\b", p.read_text()))
    assert readers == ["config.py", "realcrypto/privy.py"]  # config.py reads .env and says whether it is set
    config = (SRC / "config.py").read_text()
    assert "privy_auth_key: str = field(default=\"\", repr=False)" in config


def test_a_coin_whose_contract_differs_from_the_list_is_refused() -> None:
    """The unconfirmed decimals (cbXRP, cbDOGE, SOL, ENA) are read on chain: a mismatch names the coin and stops it."""
    fake, chain = FakePrivyApi(), FakeChain()
    configure(fake, real_money_crypto_coins="BTC,SOL")
    assert check.chain_reasons(chain.client()) == []
    sol = by_coin("SOL")
    assert sol is not None and not sol.decimals_confirmed
    chain.decimals[sol.address.lower()] = 18
    (reason,) = check.chain_reasons(chain.client())
    assert reason.code == "coin_check" and reason.message.startswith("SOL's contract says SOL with 18 decimals, not 9.")
    assert "REAL_MONEY_CRYPTO_COINS" in reason.message
    configure(fake, real_money_crypto_coins="BTC")  # not traded: not read, not refused
    assert check.chain_reasons(chain.client()) == []
