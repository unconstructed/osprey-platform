"""The second check of a new way to swap crypto on Base (CoW Protocol) before Osprey is built on it. The first one
(2026-12-26) showed that Privy signs only orders that pay the wallet itself. It buys nothing, moves nothing and prints
no keys. On the box:

  cd /opt/osprey/src && sudo docker compose exec -T api python - < /tmp/route-check.py

1. Prices: what CoW quotes for small swaps of the coins Osprey trades, against Coinbase's price; and, when CoW doesn't
   answer, exactly what it says.
2. Contracts: CoW's contracts on Base are the ones Osprey would pin.
3. The network fee in USDC: whether Privy takes it from a wallet's own USDC, and still refuses what the policy refuses.
   On an empty test wallet, so nothing can be sent.
"""

import time
from decimal import Decimal

import httpx

from osprey_api.config import from_env, set_settings
from osprey_api.prices import CoinbaseFeed
from osprey_api.realcrypto import calldata as cd
from osprey_api.realcrypto import policy as pol
from osprey_api.realcrypto import privy as pv
from osprey_api.realcrypto.chain import Chain
from osprey_api.realcrypto.coins import by_coin, tradable

COW = "https://api.cow.fi/base/api/v1"
SETTLEMENT = "0x9008D19f58AAbD9eD0D60971565AA8510560ab41"
RELAYER = "0xC92E8bdf79f0507f65a392b0ab4667716BFE0110"
APP_DATA = '{"appCode":"Osprey","metadata":{},"version":"1.3.0"}'
TEST_WALLET = "0xA23092dc2D02D4F40c549C2dB4e665C69b62C025"  # the first check's, empty: the quotes name no real wallet
NOBODY = "0x000000000000000000000000000000000000dEaD"
PATIENCE = 150  # seconds to wait for CoW in all before giving up

settings = from_env()
set_settings(settings)
coinbase = CoinbaseFeed().quoter()
cash = by_coin("USDC")
coins = [by_coin(c) for c in tradable()]


class Blocked(Exception):
    pass


def words(r: httpx.Response) -> str:
    """What an answer says: its status, its headers about limits, and the start of its text."""
    kept = {k: v for k, v in r.headers.items()
            if any(w in k for w in ("retry", "limit", "server", "content-type", "amzn", "cf-", "mitigated"))}
    return f"{r.status_code} {kept} {r.text[:200]!r}"


class Cow:
    """CoW's public API, one request at a time and slower than its limit; it waits when told to, then gives up."""

    def __init__(self) -> None:
        self.http = httpx.Client(timeout=30)
        self.waited = 0.0

    def ask(self, method: str, path: str, body: dict | None = None) -> httpx.Response:
        while True:
            time.sleep(1.5)
            r = self.http.request(method, COW + path, json=body)
            if r.status_code != 429:
                return r
            pause = float(r.headers.get("retry-after") or 30)
            print(f"   CoW said wait: {words(r)}", flush=True)
            if self.waited + pause > PATIENCE:
                raise Blocked(f"gave up after {self.waited:.0f} seconds; it asks for {pause:.0f} more")
            time.sleep(pause)
            self.waited += pause

    def quote(self, sell, buy, units: int) -> int | str:
        """The buy amount CoW quotes for `units` of `sell` after every cost, or why there is none."""
        r = self.ask("POST", "/quote", {
            "sellToken": sell.address, "buyToken": buy.address, "from": TEST_WALLET, "kind": "sell",
            "sellAmountBeforeFee": str(units), "validFor": 300, "signingScheme": "eip712", "priceQuality": "optimal",
            "appData": APP_DATA})
        if r.status_code != 200:
            try:
                return f"{r.status_code} {r.json()['errorType']}"
            except (ValueError, KeyError, TypeError):
                return words(r)
        return int(r.json()["quote"]["buyAmount"])

    def cost(self, coin, side: str, usd: int) -> str:
        """The cost of a swap in percent: what goes in against what comes out, at Coinbase's price."""
        try:
            price = Decimal(coinbase(coin.coin))
        except Exception:  # whatever Coinbase's feed raises means no price
            return "no Coinbase price"
        if side == "buy":
            out = self.quote(cash, coin, usd * 10**cash.decimals)
            got = out if isinstance(out, str) else Decimal(out) / 10**coin.decimals * price
        else:
            out = self.quote(coin, cash, int(Decimal(usd) / price * 10**coin.decimals))
            got = out if isinstance(out, str) else Decimal(out) / 10**cash.decimals
        return got if isinstance(got, str) else f"{(1 - got / usd) * 100:.2f}%"


def prices() -> None:
    print("1. PRICES: the cost of a swap, network fee included")
    cow = Cow()
    r = cow.ask("GET", "/version")
    print(f"   CoW answers: {r.status_code} {r.text[:60]}", flush=True)
    for coin in coins:
        if coin.coin in ("BTC", "ETH"):
            for side in ("buy", "sell"):
                print(f"   {coin.coin} {side}: " + ", ".join(f"${n} {cow.cost(coin, side, n)}" for n in (5, 25, 100)),
                      flush=True)
    for coin in coins:
        if coin.coin not in ("BTC", "ETH"):
            print(f"   {coin.coin} buy: $25 {cow.cost(coin, 'buy', 25)}", flush=True)


def contracts() -> None:
    print("2. CONTRACTS on Base")
    chain = Chain(settings.base_mainnet_rpc_url)
    chain.require_base()
    found = "0x" + chain._call(SETTLEMENT, cd.selector("vaultRelayer()")).hex()[-40:]
    print(f"   {'OK  ' if found == RELAYER.lower() else 'FAIL'} CoW's relayer: {found}", flush=True)
    text = "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
    domain = cd.keccak(cd.keccak(text.encode()) + cd.keccak(b"Gnosis Protocol") + cd.keccak(b"v2")
                       + (8453).to_bytes(32, "big") + bytes(12) + bytes.fromhex(SETTLEMENT[2:]))
    print(f"   {'OK  ' if chain._call(SETTLEMENT, cd.selector('domainSeparator()')) == domain else 'FAIL'} CoW's "
          "settlement contract", flush=True)


def make(app: pv.Privy, what: str, body: dict) -> dict:
    """Makes a test policy or wallet in Privy (the app secret only)."""
    r = httpx.post(f"{pv.API}/v1/{what}", headers=app._headers, json=body, timeout=30)
    if r.status_code >= 300:
        raise pv.PrivyError("rejected", f"{what}: {r.status_code} {r.text[:300]}")
    return r.json()


def fee() -> None:
    print("3. THE NETWORK FEE IN USDC, on an empty test wallet")
    app = pv.without_key(settings)
    policy = make(app, "policies", {"version": "1.0", "name": "Osprey fee check", "chain_type": "ethereum", "rules": [
        {"name": "Approve CoW's relayer", "method": "eth_sendTransaction", "action": "ALLOW", "conditions": [
            *pol._base(), pol._tx("to", "in", [cd.checksum(cash.address)]),
            pol._call(pol.APPROVE_ABI, "approve.spender", "eq", RELAYER)]}]})
    wallet = make(app, "wallets", {
        "chain_type": "ethereum", "owner_id": settings.privy_policy_owner_id,
        "additional_signers": [{"signer_id": settings.privy_auth_key_id, "override_policy_ids": [policy["id"]]}]})
    key, path = pv.load_key(settings.privy_auth_key), f"/v1/wallets/{wallet['id']}/rpc"
    for label, spender in (("approves someone else", NOBODY), ("approves CoW", RELAYER)):
        body = {"method": "eth_sendTransaction", "chain_type": "ethereum", "caip2": "eip155:8453", "sponsor": True,
                "sponsor_options": {"asset": "usdc"}, "params": {"transaction": {
                    "to": cd.checksum(cash.address), "value": 0, "chain_id": 8453,
                    "data": "0x" + cd.encode_call("approve(address,uint256)", spender, 5_000_000).hex()}}}
        payload = pv.signature_payload("POST", pv.API + path, body, settings.privy_app_id)
        r = httpx.post(pv.API + path, content=pv.canonical_json(body), timeout=60, headers={
            **app._headers, "Content-Type": "application/json", "privy-authorization-signature": pv.sign(key, payload)})
        print(f"   {label}: {r.status_code} {r.text[:400]}", flush=True)


for part in (prices, contracts, fee):
    try:
        part()
    except Exception as e:  # one part's trouble never hides the next one's answer
        print(f"   STOPPED: {type(e).__name__}: {e}", flush=True)
print("Done. Nothing was bought or moved.")
