"""Checks a new way to swap crypto on Base (CoW Protocol) before Osprey is built on it. It buys nothing, moves nothing
and prints no keys. On the box:

  cd /opt/osprey/src && sudo docker compose exec -T api python - < /tmp/route-check.py

1. Prices: what CoW quotes for small swaps of the coins Osprey trades, against Coinbase's price.
2. The lock: a test policy and an empty test wallet in Osprey's Privy app, and Osprey's key asked to sign orders for
   that wallet. The order that pays the wallet itself must be signed; every other one must be refused.
"""

import copy
import json
import time
from decimal import Decimal

import httpx

from osprey_api.config import from_env, set_settings
from osprey_api.prices import CoinbaseFeed
from osprey_api.realcrypto import calldata as cd
from osprey_api.realcrypto import policy as pol
from osprey_api.realcrypto import privy as pv
from osprey_api.realcrypto.coins import by_coin, tradable

COW = "https://api.cow.fi/base/api/v1/quote"
SETTLEMENT = "0x9008D19f58AAbD9eD0D60971565AA8510560ab41"
RELAYER = "0xC92E8bdf79f0507f65a392b0ab4667716BFE0110"
APP_DATA = '{"appCode":"Osprey","metadata":{},"version":"1.3.0"}'
APP_HASH = "0x" + cd.keccak(APP_DATA.encode()).hex()
NOBODY = "0x000000000000000000000000000000000000dEaD"  # the quotes' owner: no real wallet is named
TYPES = {
    "EIP712Domain": [{"name": n, "type": t} for n, t in (
        ("name", "string"), ("version", "string"), ("chainId", "uint256"), ("verifyingContract", "address"))],
    "Order": [{"name": n, "type": t} for n, t in (
        ("sellToken", "address"), ("buyToken", "address"), ("receiver", "address"), ("sellAmount", "uint256"),
        ("buyAmount", "uint256"), ("validTo", "uint32"), ("appData", "bytes32"), ("feeAmount", "uint256"),
        ("kind", "string"), ("partiallyFillable", "bool"), ("sellTokenBalance", "string"),
        ("buyTokenBalance", "string"))]}

settings = from_env()
set_settings(settings)
coinbase = CoinbaseFeed().quoter()
cash = by_coin("USDC")
coins = [by_coin(c) for c in tradable()]


def quote(http: httpx.Client, sell, buy, units: int) -> int | str:
    """The buy amount CoW quotes for `units` of `sell` after every cost, or why there is none."""
    time.sleep(1.1)  # CoW's public limit: one quote a second
    try:
        r = http.post(COW, json={"sellToken": sell.address, "buyToken": buy.address, "from": NOBODY, "kind": "sell",
                                 "sellAmountBeforeFee": str(units), "validFor": 300, "signingScheme": "eip712",
                                 "priceQuality": "optimal", "appData": APP_DATA})
        body = r.json()
    except (httpx.HTTPError, ValueError) as e:
        return type(e).__name__
    if r.status_code != 200:
        return f"{r.status_code} {body.get('errorType', '')}".strip()
    return int(body["quote"]["buyAmount"])


def cost(http: httpx.Client, coin, side: str, usd: int) -> str:
    """The cost of a swap in percent: what goes in against what comes out, at Coinbase's price."""
    try:
        price = Decimal(coinbase(coin.coin))
    except Exception:  # whatever Coinbase's feed raises means no price
        return "no Coinbase price"
    if side == "buy":
        out = quote(http, cash, coin, usd * 10**cash.decimals)
        got = out if isinstance(out, str) else Decimal(out) / 10**coin.decimals * price
    else:
        out = quote(http, coin, cash, int(Decimal(usd) / price * 10**coin.decimals))
        got = out if isinstance(out, str) else Decimal(out) / 10**cash.decimals
    return got if isinstance(got, str) else f"{(1 - got / usd) * 100:.2f}%"


def prices() -> None:
    print("1. PRICES: the cost of a swap, network fee included")
    with httpx.Client(timeout=30) as http:
        for coin in coins:
            if coin.coin in ("BTC", "ETH"):
                for side in ("buy", "sell"):
                    print(f"   {coin.coin} {side}: " + ", ".join(f"${n} {cost(http, coin, side, n)}"
                                                                 for n in (5, 25, 100)), flush=True)
        rest = [f"{c.coin} {cost(http, c, 'buy', 25)}" for c in coins if c.coin not in ("BTC", "ETH")]
        print("   Others, buy $25: " + (", ".join(rest) or "none"), flush=True)


# --- the lock ---

def message(field: str, operator: str, value) -> dict:
    return {"field_source": "ethereum_typed_data_message", "typed_data": {"types": TYPES, "primary_type": "Order"},
            "field": field, "operator": operator, "value": value}


def order_rule(name: str, sell: str, buy: list[str], most: int) -> dict:
    domain = [{"field_source": "ethereum_typed_data_domain", "field": f, "operator": "eq", "value": v}
              for f, v in (("chainId", "8453"), ("verifyingContract", SETTLEMENT))]
    return {"name": name, "method": "eth_signTypedData_v4", "action": "ALLOW", "conditions": [
        *domain, message("receiver", "eq", "{{wallet.address}}"), message("sellToken", "eq", sell),
        message("buyToken", "in", buy), message("sellAmount", "lte", str(most)), message("feeAmount", "eq", "0"),
        message("appData", "eq", APP_HASH), message("buyTokenBalance", "eq", "erc20")]}


def rules(chosen: list) -> list[dict]:
    addresses = [cd.checksum(c.address) for c in chosen]
    out = [order_rule("Buy with USDC", cd.checksum(cash.address), addresses, 110 * 10**6)]
    for c in chosen:
        out.append(order_rule(f"Sell {c.token}", cd.checksum(c.address), [cd.checksum(cash.address)],
                              10**c.decimals))
    out.append({"name": "Approve CoW's relayer", "method": "eth_sendTransaction", "action": "ALLOW", "conditions": [
        *pol._base(), pol._tx("to", "in", [cd.checksum(cash.address), *addresses]),
        pol._call(pol.APPROVE_ABI, "approve.spender", "eq", RELAYER)]})
    return out


def make(app: pv.Privy, what: str, body: dict) -> dict | None:
    """Makes a test policy or wallet in Privy (the app secret only), or says why Privy refused."""
    r = httpx.post(f"{pv.API}/v1/{what}", headers=app._headers, json=body, timeout=30)
    if r.status_code < 300:
        return r.json()
    print(f"   FAIL {what} ({len(r.request.content) // 1000} KB): {r.status_code} {r.text[:300]}", flush=True)
    return None


def lock() -> None:
    print("2. THE LOCK: what Osprey's key can sign for an empty test wallet")
    app = pv.without_key(settings)
    for chosen in (coins, coins[:2]):  # every coin, else two (Privy may limit a policy's size)
        body = {"version": "1.0", "name": "Osprey route check", "chain_type": "ethereum", "rules": rules(chosen)}
        policy = make(app, "policies", body)
        if policy is not None:
            break
    else:
        return
    print(f"   OK   Privy took the policy: {len(body['rules'])} rules, {len(json.dumps(body)) // 1000} KB", flush=True)
    wallet = make(app, "wallets", {
        "chain_type": "ethereum", "owner_id": settings.privy_policy_owner_id,
        "additional_signers": [{"signer_id": settings.privy_auth_key_id, "override_policy_ids": [policy["id"]]}]})
    if wallet is None:
        return
    address = cd.checksum(wallet["address"])
    print(f"   OK   test wallet {address}", flush=True)
    key, valid_to = pv.load_key(settings.privy_auth_key), int(time.time()) + 300
    good = {"types": TYPES, "primary_type": "Order",
            "domain": {"name": "Gnosis Protocol", "version": "v2", "chainId": 8453, "verifyingContract": SETTLEMENT},
            "message": {"sellToken": cd.checksum(cash.address), "buyToken": cd.checksum(coins[0].address),
                        "receiver": address, "sellAmount": "5000000", "buyAmount": "1", "validTo": valid_to,
                        "appData": APP_HASH, "feeAmount": "0", "kind": "sell", "partiallyFillable": False,
                        "sellTokenBalance": "erc20", "buyTokenBalance": "erc20"}}

    def ask(request: dict) -> tuple[str, str]:
        """Privy's answer to Osprey's key: ("signed", what) or (its error code, its words)."""
        path = f"/v1/wallets/{wallet['id']}/rpc"
        body = {"chain_type": "ethereum", **request}
        payload = pv.signature_payload("POST", pv.API + path, body, settings.privy_app_id)
        r = httpx.post(pv.API + path, content=pv.canonical_json(body), timeout=30, headers={
            **app._headers, "Content-Type": "application/json", "privy-authorization-signature": pv.sign(key, payload)})
        got = r.json()
        if r.status_code == 200:
            return "signed", str(got["data"].get("signature") or got["data"])
        return str(got.get("code") or r.status_code), str(got.get("error") or got.get("message") or "")[:160]

    def sign(**changes) -> tuple[str, str]:
        data = copy.deepcopy(good)
        data["domain"].update(changes.pop("domain", {}))
        data["message"].update(changes)
        return ask({"method": "eth_signTypedData_v4", "params": {"typed_data": data}})

    def approve(spender: str) -> tuple[str, str]:
        tx = {"to": cd.checksum(cash.address), "value": 0, "chain_id": 8453,
              "data": "0x" + cd.encode_call("approve(address,uint256)", spender, 5_000_000).hex()}
        return ask({"method": "eth_sendTransaction", "caip2": "eip155:8453", "params": {"transaction": tx}})

    code, text = sign()
    print(f"   {'OK  ' if code == 'signed' else 'FAIL'} pays the wallet itself: {code} {text}", flush=True)
    print(f"        validTo {valid_to}, buys {coins[0].token}", flush=True)
    for label, (code, text) in {
        "pays someone else": sign(receiver=NOBODY),
        "over the limit": sign(sellAmount="110000001"),
        "a coin not on the list": sign(buyToken="0x000000000000000000000000000000000000bEEF"),
        "a hidden fee": sign(feeAmount="1"),
        "other order details": sign(appData="0x" + "00" * 32),
        "another network": sign(domain={"chainId": 1}),
        "another contract": sign(domain={"verifyingContract": NOBODY}),
        "approves someone else": approve(NOBODY),
    }.items():
        refused = code == pv.POLICY_VIOLATION
        print(f"   {'OK  ' if refused else 'FAIL'} {label}: {'refused' if refused else code + ' ' + text}", flush=True)
    code, text = approve(RELAYER)  # allowed, then it can't be sent: the test wallet holds no ETH
    print(f"   {'FAIL' if code == pv.POLICY_VIOLATION else 'OK  '} approves CoW: {code} {text}", flush=True)


prices()
try:
    lock()
except (pv.PrivyError, httpx.HTTPError) as e:
    print(f"   FAIL {type(e).__name__}: {e}")
print("Done. Nothing was bought or moved.")
