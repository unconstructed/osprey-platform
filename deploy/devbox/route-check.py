"""The third check of a new way to swap crypto on Base (CoW Protocol) before Osprey is built on it. The first showed
that Privy signs only orders that pay the wallet itself; the second that CoW's main address answers no cloud server, and
points them to a second one, x402.cow.fi. This one tries that address. It buys nothing, moves nothing and prints no
keys. On the box:

  cd /opt/osprey/src && sudo docker compose exec -T api python - < /tmp/route-check.py

1. Prices: for each coin Osprey trades, the price CoW's own sources give, against Coinbase's.
2. An order: signed by Osprey's key for an empty test wallet and sent to CoW, which must refuse it only because the
   wallet is empty. That proves the whole way an order goes.
3. The network fee in USDC: whether Privy takes it from a wallet's own USDC, and still refuses what the policy refuses.
"""

import time
from decimal import Decimal

import httpx

from osprey_api.config import from_env, set_settings
from osprey_api.prices import CoinbaseFeed
from osprey_api.realcrypto import calldata as cd
from osprey_api.realcrypto import policy as pol
from osprey_api.realcrypto import privy as pv
from osprey_api.realcrypto.coins import by_coin, tradable

COW = "https://x402.cow.fi/base/api/v1"
SETTLEMENT = "0x9008D19f58AAbD9eD0D60971565AA8510560ab41"
RELAYER = "0xC92E8bdf79f0507f65a392b0ab4667716BFE0110"
APP_DATA = '{"appCode":"Osprey","metadata":{},"version":"1.3.0"}'
NOBODY = "0x000000000000000000000000000000000000dEaD"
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
http = httpx.Client(timeout=30)


def words(r: httpx.Response) -> str:
    kept = {k: v for k, v in r.headers.items() if any(w in k for w in ("retry", "limit", "server", "content-type"))}
    return f"{r.status_code} {kept} {r.text[:300]!r}"


def native(coin) -> Decimal | str:
    """CoW's price of one whole coin in ETH, or why there is none."""
    time.sleep(0.4)
    r = http.get(f"{COW}/token/{coin.address}/native_price")
    if r.status_code != 200:
        return words(r) if r.status_code == 429 else f"{r.status_code} {r.text[:60]!r}"
    return Decimal(str(r.json()["price"])) * 10**coin.decimals / 10**18


def prices() -> None:
    print("1. PRICES, as CoW sees them")
    print(f"   CoW answers: {words(http.get(COW + '/version'))}", flush=True)
    dollar = native(cash)
    if isinstance(dollar, str):
        print(f"   no price for USDC: {dollar}")
        return
    out = []
    for coin in coins:
        price = native(coin)
        if isinstance(price, str):
            out.append(f"{coin.coin} {price}")
            if price.startswith("429"):
                break
            continue
        try:
            out.append(f"{coin.coin} {(price / dollar / Decimal(coinbase(coin.coin)) - 1) * 100:+.2f}%")
        except Exception:  # whatever Coinbase's feed raises means no price
            out.append(f"{coin.coin} no Coinbase price")
    print("   against Coinbase: " + ", ".join(out), flush=True)


def make(app: pv.Privy, what: str, body: dict) -> dict:
    """Makes a test policy or wallet in Privy (the app secret only)."""
    r = httpx.post(f"{pv.API}/v1/{what}", headers=app._headers, json=body, timeout=30)
    if r.status_code >= 300:
        raise pv.PrivyError("rejected", f"{what}: {r.status_code} {r.text[:300]}")
    return r.json()


def order_and_fee() -> None:
    app, key = pv.without_key(settings), pv.load_key(settings.privy_auth_key)
    usdc, first = cd.checksum(cash.address), cd.checksum(coins[0].address)

    def said(field: str, operator: str, value) -> dict:
        return {"field_source": "ethereum_typed_data_message", "field": field, "operator": operator, "value": value,
                "typed_data": {"types": TYPES, "primary_type": "Order"}}

    rules = [
        {"name": "Buy with USDC", "method": "eth_signTypedData_v4", "action": "ALLOW", "conditions": [
            said("receiver", "eq", "{{wallet.address}}"), said("sellToken", "eq", usdc),
            said("buyToken", "in", [first]), said("sellAmount", "lte", "110000000")]},
        {"name": "Approve CoW's relayer", "method": "eth_sendTransaction", "action": "ALLOW", "conditions": [
            *pol._base(), pol._tx("to", "in", [usdc]), pol._call(pol.APPROVE_ABI, "approve.spender", "eq", RELAYER)]}]
    policy = make(app, "policies", {"version": "1.0", "name": "Osprey order check", "chain_type": "ethereum",
                                    "rules": rules})
    wallet = make(app, "wallets", {
        "chain_type": "ethereum", "owner_id": settings.privy_policy_owner_id,
        "additional_signers": [{"signer_id": settings.privy_auth_key_id, "override_policy_ids": [policy["id"]]}]})
    address, path = cd.checksum(wallet["address"]), f"/v1/wallets/{wallet['id']}/rpc"

    def ask(request: dict) -> httpx.Response:
        body = {"chain_type": "ethereum", **request}
        payload = pv.signature_payload("POST", pv.API + path, body, settings.privy_app_id)
        return httpx.post(pv.API + path, content=pv.canonical_json(body), timeout=60, headers={
            **app._headers, "Content-Type": "application/json", "privy-authorization-signature": pv.sign(key, payload)})

    print("2. AN ORDER from an empty test wallet")
    order = {"sellToken": usdc, "buyToken": first, "receiver": address, "sellAmount": "5000000", "buyAmount": "1",
             "validTo": int(time.time()) + 180, "feeAmount": "0", "kind": "sell", "partiallyFillable": False,
             "sellTokenBalance": "erc20", "buyTokenBalance": "erc20"}
    app_hash = "0x" + cd.keccak(APP_DATA.encode()).hex()
    r = ask({"method": "eth_signTypedData_v4", "params": {"typed_data": {
        "types": TYPES, "primary_type": "Order", "message": {**order, "appData": app_hash},
        "domain": {"name": "Gnosis Protocol", "version": "v2", "chainId": 8453, "verifyingContract": SETTLEMENT}}}})
    if r.status_code == 200:
        r = http.post(f"{COW}/orders", json={**order, "from": address, "appData": APP_DATA, "appDataHash": app_hash,
                                             "signingScheme": "eip712", "signature": r.json()["data"]["signature"]})
        print(f"   CoW said: {words(r)}", flush=True)
    else:
        print(f"   Privy said: {r.status_code} {r.text[:300]}", flush=True)

    print("3. THE NETWORK FEE IN USDC, on the same wallet")
    for label, spender in (("approves someone else", NOBODY), ("approves CoW", RELAYER)):
        r = ask({"method": "eth_sendTransaction", "caip2": "eip155:8453", "sponsor": True,
                 "sponsor_options": {"asset": "usdc"}, "params": {"transaction": {
                     "to": usdc, "value": 0, "chain_id": 8453,
                     "data": "0x" + cd.encode_call("approve(address,uint256)", spender, 5_000_000).hex()}}})
        print(f"   {label}: {r.status_code} {r.text[:400]}", flush=True)


for part in (prices, order_and_fee):
    try:
        part()
    except Exception as e:  # one part's trouble never hides the next one's answer
        print(f"   STOPPED: {type(e).__name__}: {e}", flush=True)
print("Done. Nothing was bought or moved.")
