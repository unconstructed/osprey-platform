"""Real money for crypto: Osprey's Privy client (realcrypto/privy.py), its policy (policy.py) and the online check
(check.py), against FakePrivyApi, FakeChain and FakeZeroEx. No network.

- The RFC 8785 canonical JSON matches a vector made with the `canonicalize` npm package in node_modules (the one
  Privy's own SDK uses), and the authorization signature verifies with Osprey's public key.
- One transaction per idempotency key, whatever is lost on the way; refusals are never tried again.
- The policy allows only the exact approve and AllowanceHolder.exec within its limits, and the online check passes
  only for the owner's own wallet with Osprey's key under exactly that policy.
- No secret in errors, logs or reprs; only privy.py (and config.py, which reads .env) touches PRIVY_AUTH_KEY.
"""

import base64
import dataclasses
import json
import logging
import re
from collections.abc import Iterator
from datetime import date
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec, ed25519
from fakes_real import (
    ALLOWANCE_HOLDER,
    ATTACKER,
    AUTH_KEY_ID,
    OWNER_DID,
    POLICY_OWNER_ID,
    PRICES,
    PRIVY_APP_ID,
    PRIVY_SECRET,
    RPC_URL,
    USDBC,
    USER_QUORUM_ID,
    WALLET,
    WALLET_ID,
    ZEROX_KEY,
    FakeChain,
    FakePrivyApi,
    FakeZeroEx,
    call,
    new_auth_key,
)

from osprey_api.config import Settings, get_settings, set_settings
from osprey_api.realcrypto import calldata as cd
from osprey_api.realcrypto import check, gate, policy
from osprey_api.realcrypto import privy as pv
from osprey_api.realcrypto.coins import REAL_COINS, by_coin

SRC = Path(__file__).resolve().parents[1] / "src" / "osprey_api"
USDC = by_coin("USDC").address  # type: ignore[union-attr]
WETH = by_coin("ETH").address  # type: ignore[union-attr]
CBBTC = by_coin("BTC").address  # type: ignore[union-attr]
REF = {c: Decimal(p) for c, p in PRICES.items() if c != "USDC"}
TODAY = date(2026, 12, 16)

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
        "real_money_privy_did": OWNER_DID, "zerox_api_key": ZEROX_KEY, "base_mainnet_rpc_url": RPC_URL, **changes}))


def with_policy(fake: FakePrivyApi, signer: bool = True) -> str:
    """Osprey's policy made in the fake Privy (as privy-policy.sh does), set as PRIVY_POLICY_ID, and Osprey's key on
    the owner's wallet with it (as the app does when the owner turns crypto on)."""
    configure(fake)
    policy_id = policy.create(fake.privy(auth_key=""), REF, POLICY_OWNER_ID, TODAY)
    configure(fake, privy_policy_id=policy_id)
    if signer:
        fake.add_signer(policy_ids=[policy_id])
    return policy_id


def approve(token: str, amount: int, spender: str = ALLOWANCE_HOLDER) -> cd.Tx:
    return cd.Tx(token, call("approve(address,uint256)", spender, amount))


def exec_tx(token: str, amount: int, operator: str = "0x" + "5e" * 20) -> cd.Tx:
    return cd.Tx(ALLOWANCE_HOLDER, call("exec(address,address,uint256,address,bytes)", operator, token, amount,
                                        operator, b"\x12"))


def send(client: pv.Privy, tx: cd.Tx, key: str = "swap-1:0:swap:0", nonce: int | None = None) -> pv.Sent:
    return client.send_transaction(WALLET_ID, tx, key=key, nonce=nonce)


def refused(client: pv.Privy, tx: cd.Tx, key: str = "swap-1:0:swap:0", nonce: int | None = None) -> str:
    with pytest.raises(pv.PrivyError) as e:
        send(client, tx, key, nonce)
    return e.value.code


# --- canonical JSON and the signature ---

def test_the_canonical_json_matches_the_canonicalize_npm_package() -> None:
    assert pv.canonical_json(json.loads(VECTOR_IN)).decode("utf-8") == VECTOR_OUT
    assert pv.canonical_json({"b": 1, "a": [{"d": None, "c": "x"}]}) == b'{"a":[{"c":"x","d":null}],"b":1}'
    for bad in (1.5, 2**53, {1: "x"}, b"bytes"):
        with pytest.raises(ValueError):
            pv.canonical_json({"v": bad})


def test_the_signature_covers_the_request_and_verifies_with_the_public_key() -> None:
    fake = FakePrivyApi()
    fake.add_signer(policy_ids=[])  # no policy: the fake lets anything through, so the signature is what's tested
    sent = send(fake.privy(), approve(USDC, 5_000_000), key="swap-9:0:approve:0", nonce=7)
    method, path, body = fake.requests[-1]
    assert (method, path) == ("POST", f"/v1/wallets/{WALLET_ID}/rpc")
    assert body == {"method": "eth_sendTransaction", "caip2": "eip155:8453", "chain_type": "ethereum",
                    "reference_id": "swap-9:0:approve:0", "params": {"transaction": {
                        "to": cd.checksum(USDC), "data": approve(USDC, 5_000_000).data_hex, "value": 0,
                        "chain_id": 8453, "nonce": 7}}}
    assert sent.tx_hash.startswith("0x") and sent.reference_id == "swap-9:0:approve:0"
    payload = pv.signature_payload("POST", f"https://api.privy.io/v1/wallets/{WALLET_ID}/rpc", body, PRIVY_APP_ID,
                                   "swap-9:0:approve:0")
    key = pv.load_key(fake.auth_key)
    signature = pv.sign(key, payload)
    assert pv.verify(fake.public_key, payload, signature)
    assert not pv.verify(fake.public_key, {**payload, "body": {**body, "reference_id": "other"}}, signature)
    assert not pv.verify(new_auth_key()[1], payload, signature)
    # Another key, or no key, gets nothing signed: Privy refuses, nothing is sent.
    assert refused(fake.privy(auth_key=new_auth_key()[0]), approve(USDC, 1), key="k-2") == "rejected"
    assert refused(fake.privy(auth_key=""), approve(USDC, 1), key="k-3") == "bad_key"
    assert len(fake.sent) == 1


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
    chain.fund(WALLET, "ETH_GAS", 10**17)
    fake = FakePrivyApi(chain)
    with_policy(fake)
    for fail in (["lost"], ["500"], ["lost", "timeout"], ["connect", "429"]):
        fake.fail_next = list(fail)
        key = f"swap-{len(fake.sent) + 1}:0:approve:0"
        sent = send(fake.privy(), approve(USDC, 10_000_000), key=key, nonce=len(fake.sent))
        assert [b["reference_id"] for b in fake.rpc_requests()[-len(fail) - 1:]] == [key] * (len(fail) + 1)
        assert chain.txs[sent.tx_hash]["nonce"] == hex(len(fake.sent) - 1)
    assert len(fake.sent) == 4 and len(chain.mempool) == 4  # one each, however many tries


def test_no_clear_answer_says_it_may_have_been_sent() -> None:
    fake = FakePrivyApi()
    with_policy(fake)
    for fail, code, maybe, tries in ((["timeout"] * 3, "timeout", True, 3), (["connect"] * 3, "unavailable", False, 3),
                                     (["lost", "connect", "connect"], "timeout", True, 3),
                                     (["429"] * 3, "unavailable", False, 3)):
        before = len(fake.rpc_requests())
        fake.fail_next = list(fail)
        with pytest.raises(pv.PrivyError) as e:
            send(fake.privy(), approve(USDC, 1_000_000), key=f"k-{before}")
        assert (e.value.code, e.value.maybe_sent, len(fake.rpc_requests()) - before) == (code, maybe, tries)
    assert len(fake.sent) == 1  # the 'lost' one went through; Osprey resolves it on the chain by its nonce


def test_a_refusal_is_never_tried_again_and_nothing_is_sent() -> None:
    fake = FakePrivyApi()
    with_policy(fake)
    assert refused(fake.privy(), approve(USDC, 1_000_000, spender=ATTACKER)) == "policy_denied"
    assert len(fake.rpc_requests()) == 1 and fake.sent == []
    fake.wallets[WALLET_ID]["additional_signers"] = []  # the owner removed Osprey's key
    assert refused(fake.privy(), approve(USDC, 1_000_000), key="k-2") == "rejected"
    with pytest.raises(pv.PrivyError) as e:
        send(fake.privy(), cd.Tx(USDC, b"", value=1), key="k-3")
    assert e.value.code == "rejected"
    with pytest.raises(pv.PrivyError):
        send(fake.privy(), approve(USDC, 1), key="not a key!")
    assert len(fake.rpc_requests()) == 2 and fake.sent == []


def test_the_fake_keeps_a_pinned_nonce_and_can_be_told_not_to() -> None:
    chain = FakeChain()
    chain.fund(WALLET, "ETH_GAS", 10**17)
    fake = FakePrivyApi(chain)
    with_policy(fake)
    first = send(fake.privy(), approve(USDC, 2_000_000), key="swap-1:0:approve:0", nonce=0)
    assert chain.txs[first.tx_hash]["nonce"] == "0x0"
    chain.mine()
    # Another signing at a used nonce: the chain refuses it (Privy answers with an error). The worker never does this.
    assert refused(fake.privy(), approve(USDC, 2_000_000), key="swap-1:0:approve:1", nonce=0) == "rejected"
    fake.honour_nonce = False  # if Privy ignored the nonce, it would take the next one (the read-back catches it)
    again = send(fake.privy(), approve(USDC, 2_000_000), key="swap-1:0:approve:2", nonce=0)
    assert chain.txs[again.tx_hash]["nonce"] == "0x1"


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

def test_the_policy_limits_come_from_the_caps_and_sit_above_them() -> None:
    lims = {lim.coin: lim for lim in policy.limits(REF)}
    assert (lims["USDC"].per_approve, lims["USDC"].per_day) == (110_000_000, 1_100_000_000)
    assert (lims["BTC"].per_approve, lims["BTC"].per_day) == (800_000, 4_000_000)  # 0.008 and 0.04 BTC
    assert (lims["ETH"].per_approve, lims["ETH"].per_day) == (2 * 10**17, 10**18)  # 0.2 and 1 ETH
    set_settings(dataclasses.replace(get_settings(), real_money_crypto_max_trade_usd=50.0,
                                     real_money_crypto_coins="BTC"))
    assert [(lim.coin, lim.per_approve) for lim in policy.limits(REF)] == [("USDC", 55_000_000), ("BTC", 400_000)]
    # A $100 sell still fits after a 75% fall; a buy at the cap always fits.
    trade = get_settings().real_money_crypto_max_trade_usd
    for lim in policy.limits(REF):
        price = REF.get(lim.coin, Decimal(1)) / (4 if lim.coin != "USDC" else 1)
        assert Decimal(lim.per_approve) / 10**lim.decimals * price >= Decimal(str(trade))
    assert policy.name(TODAY) == f"Osprey real crypto {TODAY.isoformat()}"
    assert policy.approve_name(policy.limits(REF)[1]) == "Approve cbBTC (BTC=50000.00)"
    assert policy.swap_name(policy.limits(REF)[1]) == "Swap cbBTC via 0x"


def test_the_policy_allows_only_the_exact_approve_and_exec() -> None:
    fake = FakePrivyApi()
    with_policy(fake)
    privy = fake.privy()
    n = iter(range(1000))
    ok = [approve(USDC, 100_000_000), approve(USDC, 110_000_000), approve(CBBTC, 800_000), approve(WETH, 2 * 10**17),
          exec_tx(USDC, 100_000_000), exec_tx(CBBTC, 800_000), exec_tx(WETH, 10**17)]
    for tx in ok:
        send(privy, tx, key=f"k-{next(n)}")
    bad = [approve(USDC, 110_000_001), approve(CBBTC, 800_001), approve(USDC, 1, spender=ATTACKER),
           approve(USDBC, 1), cd.Tx(USDC, call("transfer(address,uint256)", ATTACKER, 1)),
           cd.Tx(ALLOWANCE_HOLDER, call("transferFrom(address,address,address,uint256)", USDC, WALLET, ATTACKER, 1)),
           exec_tx(USDBC, 1), exec_tx(USDC, 110_000_001), cd.Tx(ATTACKER, b""), cd.Tx(ATTACKER, ok[0].data),
           cd.Tx(ALLOWANCE_HOLDER, ok[0].data), cd.Tx(USDC, ok[4].data)]
    for tx in bad:
        assert refused(privy, tx, key=f"k-{next(n)}") == "policy_denied", tx
    assert len(fake.sent) == len(ok)
    policy_json = next(iter(fake.policies.values()))
    base = {"to": cd.checksum(USDC), "data": ok[0].data_hex, "value": 0, "chain_id": 8453}
    assert fake.allows(policy_json, base)
    for change in ({"value": 1}, {"chain_id": 1}, {"chain_id": 84532}, {"to": cd.checksum(USDBC)}):
        assert not fake.allows(policy_json, {**base, **change}), change
    assert {r["method"] for r in policy_json["rules"]} == {"eth_sendTransaction"}
    assert {r["action"] for r in policy_json["rules"]} == {"ALLOW"}
    assert all(c["value"] == "0" for r in policy_json["rules"] for c in r["conditions"] if c["field"] == "value")


def test_the_policy_holds_no_day_limit_osprey_does() -> None:
    """Privy refuses a 24-hour sum (a 'reference' condition) on eth_sendTransaction, the method Osprey sends with, so
    the policy limits each approve and swap and Osprey's worker holds the day limits (test_real_worker.py)."""
    fake = FakePrivyApi()
    with_policy(fake)
    rules = next(iter(fake.policies.values()))["rules"]
    assert all(c["field_source"] != "reference" for r in rules for c in r["conditions"])
    privy = fake.privy()
    for i in range(12):  # past $1,100 of USDC in a day: Privy allows each one under the per-approve limit
        send(privy, approve(USDC, 100_000_000), key=f"k-{i}")
    configure(fake)
    sum_rule = {"name": "Day", "method": "eth_sendTransaction", "action": "ALLOW", "conditions": [
        {"field_source": "reference", "field": "aggregation.agg-1", "operator": "lte", "value": "1"}]}
    with pytest.raises(pv.PrivyError):
        fake.privy(auth_key="").create_policy(policy.policy_body("Osprey real crypto 2026-12-20", [sum_rule],
                                                                 POLICY_OWNER_ID))


def test_every_real_coin_fits_the_policy_and_privys_rule_names() -> None:
    """Every real coin: two rules a token, each name under Privy's 50 characters."""
    fake = FakePrivyApi()
    every = [c.coin for c in REAL_COINS if c.coin != "USDC"]
    prices = {c: Decimal(1) for c in every}
    configure(fake, real_money_crypto_coins=",".join(every))
    policy_id = policy.create(fake.privy(auth_key=""), prices, POLICY_OWNER_ID, TODAY)
    configure(fake, privy_policy_id=policy_id, real_money_crypto_coins=",".join(every))
    fake.add_signer(policy_ids=[policy_id])
    made = fake.policies[policy_id]["rules"]
    assert len(made) == 2 * 36 and max(len(r["name"]) for r in made) <= policy.MAX_RULE_NAME == 49
    info = fake.privy().policy(policy_id)
    assert policy.problems(info) == [] and policy.prices_in(info) == {c: Decimal("1.00") for c in every}
    assert len(policy.name(TODAY)) <= 100  # Privy's limit on a policy's name
    aero = next(lim for lim in policy.limits(prices) if lim.coin == "AERO")
    privy = fake.privy()
    send(privy, approve(aero.address, aero.per_approve), key="aero")
    assert refused(privy, approve(aero.address, aero.per_approve + 1), key="aero-more") == "policy_denied"
    long_name = {"name": "x" * 50, "method": "eth_sendTransaction", "action": "ALLOW", "conditions": []}
    with pytest.raises(pv.PrivyError):  # as Privy refused 50 to 56 characters on 2026-12-20
        fake.privy(auth_key="").create_policy(policy.policy_body(policy.name(TODAY), [long_name], POLICY_OWNER_ID))


def test_a_coin_under_a_cent_keeps_six_figures_of_its_price_and_its_limits() -> None:
    """Cents alone made $0.0012 a price of 0.00 (limits() raised) and $0.0199 a price of 0.01 (limits ~2x loose)."""
    fake = FakePrivyApi()
    prices = {"BTC": Decimal(50_000), "ETH": Decimal(2_000), "TOSHI": Decimal("0.000412345678"),
              "DEGEN": Decimal("0.0199"), "B3": Decimal("0.00123")}
    configure(fake, real_money_crypto_coins="BTC,ETH,TOSHI,DEGEN,B3")
    assert policy.reference(prices) == {"ETH": Decimal("2000.00"), "BTC": Decimal("50000.00"),
                                        "DEGEN": Decimal("0.0199"), "TOSHI": Decimal("0.000412345"),
                                        "B3": Decimal("0.00123")}
    lims = {lim.coin: lim for lim in policy.limits(prices)}
    for coin in ("TOSHI", "DEGEN", "B3"):  # within 0.001% of the limits at the exact price, never looser
        exact = Decimal(4 * 100) / prices[coin] * 10**18
        assert exact * Decimal("0.99999") <= lims[coin].per_approve <= exact * Decimal("1.00001")
    assert policy.approve_name(lims["TOSHI"]) == "Approve TOSHI (TOSHI=0.000412345)"
    assert all(len(policy.approve_name(lim)) <= policy.MAX_RULE_NAME for lim in lims.values())
    policy_id = policy.create(fake.privy(auth_key=""), prices, POLICY_OWNER_ID, TODAY)
    configure(fake, privy_policy_id=policy_id, real_money_crypto_coins="BTC,ETH,TOSHI,DEGEN,B3")
    info = fake.privy().policy(policy_id)
    assert policy.problems(info) == [] and policy.prices_in(info) == policy.reference(prices)
    out: list[str] = []
    assert policy.main(["plan"], fake.privy(auth_key=""), prices.__getitem__, out.append) == 0
    assert any("(at $0.000412345 a TOSHI)" in line for line in out)
    assert policy.rounded(Decimal("123456.789")) == Decimal("123456.78")  # never fewer than the cents
    for bad in (Decimal(0), Decimal(-1), Decimal("NaN")):
        with pytest.raises(ValueError):
            policy.rounded(bad)
    assert policy.representable("TOSHI", Decimal("0.0000001")) is None
    assert "round to nothing" in str(policy.representable("AERO", Decimal("1E+25")))
    assert policy.representable("AERO", Decimal(0)) is not None
    assert policy.representable("AERO", Decimal("1E-90")) is not None  # its rule's name would be too long


def test_the_policy_must_be_exactly_osprey_s_for_the_caps_now() -> None:
    fake = FakePrivyApi()
    policy_id = with_policy(fake)
    privy = fake.privy()
    info = privy.policy(policy_id)
    assert policy.problems(info) == []
    assert [lim.per_approve for lim in policy.limits_of(info)] == [lim.per_approve for lim in policy.limits(REF)]
    # Privy reordering rules and conditions or changing address case doesn't matter; a changed limit does.
    shuffled = dataclasses.replace(info, rules=[{**r, "id": "other", "conditions": [
        {**c, "value": [v.upper() for v in c["value"]] if isinstance(c["value"], list) else c["value"]}
        for c in reversed(r["conditions"])]} for r in reversed(info.rules)])
    assert policy.problems(shuffled) == [] and policy.rules_hash(shuffled) == policy.rules_hash(info)
    looser = json.loads(json.dumps(info.rules).replace('"110000000"', '"990000000"'))
    assert [r.code for r in policy.problems(dataclasses.replace(info, rules=looser))] == ["policy_rules"]
    assert policy.rules_hash(dataclasses.replace(info, rules=looser)) != policy.rules_hash(info)
    extra = [*info.rules, {"name": "x", "method": "eth_sendTransaction", "action": "ALLOW", "conditions": []}]
    assert [r.code for r in policy.problems(dataclasses.replace(info, rules=extra))] == ["policy_rules"]
    assert [r.code for r in policy.problems(dataclasses.replace(info, name="Mine"))] == ["policy_rules"]
    for owner in (None, PRIVY_APP_ID, AUTH_KEY_ID, "someone-else"):
        assert [r.code for r in policy.problems(dataclasses.replace(info, owner_id=owner))] == ["policy_owner"]
    configure(fake, privy_policy_id=policy_id, real_money_crypto_max_trade_usd=200.0)
    assert [r.code for r in policy.problems(info)] == ["policy_rules"]
    configure(fake, privy_policy_id=policy_id, real_money_crypto_coins="BTC")
    assert [r.message for r in policy.problems(info)] == [
        "Osprey's Privy policy is for other coins. Make a new one with privy-policy.sh, then turn crypto off and on."]


def test_the_policy_cli_makes_it_with_the_app_secret_only() -> None:
    fake = FakePrivyApi()
    configure(fake, privy_auth_key="", privy_policy_id="")
    out: list[str] = []
    quote = REF.__getitem__
    assert policy.main(["plan"], fake.privy(auth_key=""), quote, out.append) == 0
    assert out == ["USDC: at most 110 an approve and 1100 approved in 24 hours",
                   "WETH: at most 0.2 an approve and 1 approved in 24 hours (at $2,000.00 a ETH)",
                   "cbBTC: at most 0.008 an approve and 0.04 approved in 24 hours (at $50,000.00 a BTC)"]
    out.clear()
    assert policy.main(["show"], fake.privy(auth_key=""), quote, out.append) == 0
    shown = json.loads(out[0])
    assert shown["policy"]["owner_id"] == POLICY_OWNER_ID and len(shown["policy"]["rules"]) == 6
    assert fake.requests == []
    out.clear()
    assert policy.main(["create"], fake.privy(auth_key=""), quote, out.append) == 0
    policy_id = out[-1].removeprefix("PRIVY_POLICY_ID=")
    made = fake.policies[policy_id]
    assert made["owner_id"] == POLICY_OWNER_ID and made["name"].startswith("Osprey real crypto ")
    assert [(m, p) for m, p, _ in fake.requests] == [("POST", "/v1/policies")]  # the policy alone
    assert fake.rpc_requests() == []  # nothing signed
    for bad in ({"privy_policy_owner_id": ""}, {"privy_policy_owner_id": AUTH_KEY_ID},
                {"privy_policy_owner_id": PRIVY_APP_ID}, {"real_money_crypto_max_trade_usd": 0.0}):
        configure(fake, privy_auth_key="", **bad)
        out.clear()
        assert policy.main(["create"], fake.privy(auth_key=""), quote, out.append) == 2, bad
        assert out[0].startswith("Stopped:")
    configure(fake, privy_auth_key="", real_money_crypto_max_trade_usd=100.0)
    fake.fail_next = ["connect"]
    out.clear()
    assert policy.main(["create"], fake.privy(auth_key=""), quote, out.append) == 1
    assert policy.main(["delete"], fake.privy(auth_key=""), quote, out.append) == 2
    # A coin Coinbase doesn't price now is named (BAL and YGG on 2026-12-20); no price at all says so; nothing made.
    out.clear()
    made_before = len(fake.policies)
    assert policy.main(["create"], fake.privy(auth_key=""), {"BTC": Decimal(50_000)}.__getitem__, out.append) == 1
    assert out == ["Stopped: Coinbase has no price for ETH right now. Take them out of REAL_MONEY_CRYPTO_COINS in "
                   "/opt/osprey/.env, or try again in a minute."]
    out.clear()
    no_prices: dict[str, Decimal] = {}
    assert policy.main(["plan"], fake.privy(auth_key=""), no_prices.__getitem__, out.append) == 1
    assert out == ["Stopped: Coinbase's prices can't be read right now. Try again in a minute."]
    assert len(fake.policies) == made_before


# --- the online check and the smoke test ---

def test_the_online_check_passes_only_with_the_owners_wallet_osprey_s_key_and_its_policy() -> None:
    chain, fake = FakeChain(), FakePrivyApi()
    policy_id = with_policy(fake, signer=False)

    def codes(privy: pv.Privy | None = None) -> list[str]:
        return [r.code for r in check.wallet_check(privy or fake.privy(), chain.client(), OWNER_DID).reasons]

    assert codes() == ["no_signer"]  # before the owner turns it on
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


def test_the_smoke_test_ends_with_a_request_the_policy_refuses() -> None:
    chain, fake, zx = FakeChain(), FakePrivyApi(), FakeZeroEx()
    with_policy(fake, signer=False)
    out: list[str] = []

    def run() -> bool:
        out.clear()
        return check.run(fake.privy(), chain.client(), zx.client(), lambda c: Decimal(PRICES[c]), OWNER_DID,
                         out.append)

    assert run()  # before turning on: the refusal is skipped, nothing failed
    assert out[-1].startswith("SKIP Policy refusal") and fake.rpc_requests() == []
    assert any(line.startswith("SKIP Privy: Osprey's key isn't on your wallet yet") for line in out)
    fake.add_signer(policy_ids=[next(iter(fake.policies))])
    assert run(), out
    assert out[-1] == "OK   Policy refusal: Privy's policy refused a call Osprey never makes, as it should."
    assert [line[:4] for line in out] == ["OK  "] * len(out)
    assert len(fake.rpc_requests()) == 1 and fake.sent == []
    fake.add_signer(policy_ids=[])  # a signer without the policy: the probe goes through, and says so
    good, text = check.probe(fake.privy(), WALLET_ID)
    assert not good and text.startswith("DANGER") and len(fake.sent) == 1
    assert not run() and any(line.startswith("FAIL Privy: Osprey's key is on your wallet without") for line in out)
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
            send(privy, approve(USDC, 1_000_000), key=f"k-{fail}")
        except pv.PrivyError as e:
            messages += [str(e), repr(e), e.message]
    for tx in (approve(USDC, 1, spender=ATTACKER), approve(USDC, 2)):
        try:
            send(privy, tx, key="k-twice" if tx.data[-1] == 2 else "k-denied", nonce=0)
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
