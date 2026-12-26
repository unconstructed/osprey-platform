"""Waits until Privy takes network fees in USDC on Base, then proves it on an empty test wallet. It buys nothing, moves
nothing and prints no keys. On the box:

  cd /opt/osprey/src && sudo docker compose exec -T api python - < /tmp/fee-check.py

Leave it running while you change Fee sponsorship in Privy's dashboard: it asks Privy again every 10 seconds, for up to
10 minutes, and says so as soon as the setting is there.
"""

import time

import httpx

from osprey_api.config import from_env, set_settings
from osprey_api.realcrypto import calldata as cd
from osprey_api.realcrypto import policy as pol
from osprey_api.realcrypto import privy as pv
from osprey_api.realcrypto.coins import by_coin

RELAYER = "0xC92E8bdf79f0507f65a392b0ab4667716BFE0110"  # CoW's, the only one Osprey's key may approve
NOBODY = "0x000000000000000000000000000000000000dEaD"
OTHERS = {"Base Sepolia": 84532, "Ethereum": 1, "Optimism": 10, "Arbitrum": 42161, "Polygon": 137}
ABSENT = ("is not configured", "not supported", "unsupported", "no answer")

settings = from_env()
set_settings(settings)
app, key = pv.without_key(settings), pv.load_key(settings.privy_auth_key)
usdc = cd.checksum(by_coin("USDC").address)


def make(what: str, body: dict) -> dict:
    """Makes a test policy or wallet in Privy (the app secret only)."""
    r = httpx.post(f"{pv.API}/v1/{what}", headers=app._headers, json=body, timeout=30)
    if r.status_code >= 300:
        raise SystemExit(f"Stopped at {what}: {r.status_code} {r.text[:300]}")
    return r.json()


policy = make("policies", {"version": "1.0", "name": "Osprey fee check", "chain_type": "ethereum", "rules": [
    {"name": "Approve CoW's relayer", "method": "eth_sendTransaction", "action": "ALLOW", "conditions": [
        *pol._base(), pol._tx("to", "in", [usdc]), pol._call(pol.APPROVE_ABI, "approve.spender", "eq", RELAYER)]}]})
wallet = make("wallets", {
    "chain_type": "ethereum", "owner_id": settings.privy_policy_owner_id,
    "additional_signers": [{"signer_id": settings.privy_auth_key_id, "override_policy_ids": [policy["id"]]}]})
path = f"/v1/wallets/{wallet['id']}/rpc"


def ask(spender: str, chain: int = 8453, asset: str | None = "usdc") -> str:
    """What Privy says to an approval whose network fee the wallet pays in `asset` (None: nobody said who pays)."""
    options = {"sponsor_options": {"asset": asset}} if asset else {}
    body = {"chain_type": "ethereum", "method": "eth_sendTransaction", "caip2": f"eip155:{chain}", "sponsor": True,
            **options, "params": {"transaction": {
                "to": usdc, "value": 0, "chain_id": chain,
                "data": "0x" + cd.encode_call("approve(address,uint256)", spender, 5_000_000).hex()}}}
    payload = pv.signature_payload("POST", pv.API + path, body, settings.privy_app_id)
    try:
        r = httpx.post(pv.API + path, content=pv.canonical_json(body), timeout=60, headers={
            **app._headers, "Content-Type": "application/json", "privy-authorization-signature": pv.sign(key, payload)})
    except httpx.HTTPError as e:
        return f"no answer ({type(e).__name__})"
    return f"{r.status_code} {r.text[:300]}"


def there(answer: str) -> bool:
    return not any(words in answer.lower() for words in ABSENT)


print(f"Your Privy app's ID: {settings.privy_app_id}  (the app open in the dashboard must have this ID)", flush=True)
said = ask(NOBODY)
if not there(said):
    print(f"NOT YET: {said}")
    near = [(n, c, "usdc") for n, c in OTHERS.items()] + [("Base", 8453, "usdt"), ("Base", 8453, "eurc")]
    found = [f"{asset.upper()} on {n}" for n, c, asset in near if there(ask(NOBODY, c, asset))]
    print(f"  This app has: {', '.join(found) or 'no tokens at all, so nothing was saved for this app'}")
    print(f"  With no token named, Privy says: {ask(NOBODY, asset=None)}")
    print("Change it in the dashboard now. This keeps looking, for up to 10 minutes...", flush=True)
end = time.monotonic() + 600
while not there(said) and time.monotonic() < end:
    time.sleep(10)
    said = ask(NOBODY)
if not there(said):
    print("Still not there after 10 minutes. Send me what's above and a screenshot of the Fee sponsorship page.")
else:
    print("OK: Privy takes network fees in USDC on Base now.")
    print(f"  approves someone else: {said}")
    print(f"  approves CoW: {ask(RELAYER)}")
    print("Done. Nothing was bought or moved.")
