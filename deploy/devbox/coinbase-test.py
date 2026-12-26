#!/usr/bin/env python3
"""Can one Coinbase login hold and trade both crypto and stocks from an outside app? (owner, 2026-12-25)

    curl -fsSL https://raw.githubusercontent.com/unconstructed/osprey-platform/<commit>/deploy/devbox/coinbase-test.py \
      -o /tmp/coinbase-test.py && python3 /tmp/coinbase-test.py

A one-off test with the owner's own accounts, through SnapTrade's API (api.snaptrade.com). Not part of the app: nothing
here touches Osprey's database, wallet or .env. It asks for the SnapTrade keys on the screen and never saves or prints
them. REAL MONEY: each trade is about 5 USD and is sent only after you type YES. An order is sent once and never tried
again by itself. It sells only what it just bought.

The connection (a SnapTrade user made for this test, and its secret) is kept in ~/.osprey-coinbase-test.json, readable
by you only, so that the stock half can run on another day. The last question deletes it.
"""
import base64
import getpass
import hashlib
import hmac
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime
from decimal import ROUND_DOWN, Decimal
from zoneinfo import ZoneInfo

HOST = os.environ.get("SNAPTRADE_HOST", "https://api.snaptrade.com")  # another host only to try this file out
STATE = os.path.expanduser("~/.osprey-coinbase-test.json")
SPEND = Decimal(5)  # USD a trade
MAX_SHARE = Decimal(20)  # the most one whole share may cost, if part of a share is refused
STOCK, CHEAP_STOCK = "AAPL", "F"
CLOSED = {"2026-12-25", "2027-01-01"}  # market holidays near this test
DONE = {"EXECUTED"}
DEAD = {"FAILED", "REJECTED", "CANCELED", "PARTIAL_CANCELED", "EXPIRED"}


class Refused(Exception):
    """The API said no, in its own words."""


class Unknown(Exception):
    """No clear answer: an order may or may not have gone through."""


class Api:
    def __init__(self, client_id: str, consumer_key: str) -> None:
        self.client_id, self.consumer_key, self.user = client_id, consumer_key, {}

    def call(self, method: str, path: str, body=None, **query):
        q = urllib.parse.urlencode({"clientId": self.client_id, "timestamp": int(time.time()), **self.user, **query})
        signed = json.dumps({"content": body or None, "path": path, "query": q}, separators=(",", ":"), sort_keys=True)
        digest = hmac.new(self.consumer_key.encode(), signed.encode(), hashlib.sha256).digest()
        req = urllib.request.Request(f"{HOST}{path}?{q}", method=method, data=json.dumps(body).encode() if body else None)
        req.add_header("Signature", base64.b64encode(digest).decode())
        req.add_header("Content-Type", "application/json")
        req.add_header("User-Agent", "coinbase-test")
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                raw = r.read()
        except urllib.error.HTTPError as e:
            said = e.read().decode(errors="replace")[:400]
            if e.code >= 500:
                raise Unknown(f"{method} {path}: {e.code} {said}") from None
            raise Refused(f"{method} {path}: {e.code} {said}") from None
        except OSError as e:
            raise Unknown(type(e).__name__) from None
        try:
            return json.loads(raw) if raw else None
        except ValueError:
            raise Unknown("an answer that isn't JSON") from None


def yes(question: str) -> bool:
    return input(f"{question} Type YES to do it: ").strip() == "YES"


def connect(api: Api) -> None:
    """Uses the SnapTrade user saved by the last run, or makes one for this test."""
    if os.path.exists(STATE):
        with open(STATE) as f:
            api.user = json.load(f)
        print("Using the connection from last time.")
        return
    made = api.call("POST", "/snapTrade/registerUser", {"userId": f"osprey-test-{int(time.time())}"})
    api.user = {"userId": made["userId"], "userSecret": made["userSecret"]}
    with os.fdopen(os.open(STATE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
        json.dump(api.user, f)


def link(api: Api) -> None:
    where = api.call("POST", "/snapTrade/login", {"broker": "COINBASE", "connectionType": "trade"})
    print("\nOpen this link in your browser and sign in to Coinbase (it works for a few minutes, don't share it):\n")
    print(where["redirectURI"])
    input("\nPress Enter once it says you're connected. ")


def coinbase_accounts(api: Api) -> list:
    """Every account behind the Coinbase connection. (SnapTrade closed the older GET /accounts to new customers.)"""
    found = []
    for c in api.call("GET", "/authorizations"):
        if c["brokerage"]["slug"] == "COINBASE" and not c.get("disabled"):
            for a in api.call("GET", f"/connections/{c['id']}/accounts")["results"]:
                found.append({**a, "allows": c.get("type")})
    return found


def cash_of(api: Api, account: str) -> dict:
    """Cash by currency. A new connection can take a moment to load, so it looks again for about half a minute."""
    for wait in (0, 5, 10, 15):
        time.sleep(0 if HOST.startswith("http://127.") else wait)
        try:
            held = api.call("GET", f"/accounts/{account}/balances/v2")["cash"]
        except (Refused, Unknown):
            continue
        if held:
            return {c["currency"]: Decimal(str(c["amount"])) for c in held}
    return {}


def settle(api: Api, account: str, order: dict) -> tuple:
    """Waits up to a minute for an order to finish: (status, how much filled, at what price)."""
    o = order
    for i in range(12):
        status = o.get("status") or "PENDING"
        if status in DONE | DEAD:
            break
        time.sleep(0 if HOST.startswith("http://127.") else 5)
        try:
            o = api.call("GET", f"/accounts/{account}/orders/{order['brokerage_order_id']}")
        except (Refused, Unknown):
            continue  # reading again is safe
    return o.get("status") or "PENDING", Decimal(str(o.get("filled_quantity") or 0)), o.get("execution_price")


def round_trip(api: Api, account: str, name: str, buy, sell) -> str:
    """Buys, then sells what was bought. `buy()` and `sell(quantity)` each send one order."""
    status, got, price = settle(api, account, buy())
    print(f"  Buy: {status}, {got} {name} at {price}")
    if got <= 0:
        return f"NOT BOUGHT ({status}). Look in Coinbase before running this again."
    if not yes(f"  Sell the {got} {name} now?"):
        return f"BOUGHT, not sold: {got} {name} is still in your Coinbase account."
    try:
        status, sold, price = settle(api, account, sell(got))
    except (Refused, Unknown) as e:
        return f"BOUGHT, but the sale failed ({e}). Sell {got} {name} in Coinbase."
    print(f"  Sell: {status}, {sold} {name} at {price}")
    return "WORKS: bought and sold" if sold >= got else f"BOUGHT, sold {sold} of {got} ({status}). Check Coinbase."


def crypto(api: Api, account: str, cash: dict) -> str:
    pay = next((c for c in ("USD", "USDC") if cash.get(c, 0) >= SPEND + 1), None)
    if not pay:
        print(f"\nSnapTrade shows less than {SPEND + 1} USD or USDC here.")
        pay = input("If Coinbase itself shows more, type USD or USDC (whichever you hold). Or press Enter to skip: ").strip().upper()
        if pay not in ("USD", "USDC"):
            return f"SKIPPED: SnapTrade shows less than {SPEND + 1} USD or USDC"
    pair = f"BTC-{pay}"
    ask = Decimal(api.call("GET", f"/accounts/{account}/trading/instruments/cryptocurrencyPairs/{pair}/quote")["ask"])
    amount = (SPEND / ask).quantize(Decimal("0.00000001"), ROUND_DOWN)
    if not yes(f"\nREAL MONEY. Buy {amount} BTC with about {SPEND} {pay}?"):
        return "SKIPPED by you"

    def send(side: str, qty: Decimal):
        order = api.call("POST", f"/accounts/{account}/trading/crypto", {
            "instrument": {"symbol": pair, "type": "CRYPTOCURRENCY_PAIR"}, "side": side, "type": "MARKET",
            "time_in_force": "IOC", "amount": f"{qty:f}"})
        return {"brokerage_order_id": order["brokerage_order_id"], **(order.get("order") or {})}

    return round_trip(api, account, "BTC", lambda: send("BUY", amount), lambda qty: send("SELL", qty))


def market_open(now: datetime) -> bool:
    minute = now.hour * 60 + now.minute
    return now.weekday() < 5 and now.date().isoformat() not in CLOSED and 9 * 60 + 30 <= minute < 16 * 60


def stock(api: Api, account: str) -> str:
    if not market_open(datetime.now(ZoneInfo("America/New_York"))):
        return "SKIPPED: the stock market is closed. Run this again on a weekday, 9:30 AM to 4 PM New York time"

    def send(symbol: str, side: str, **size):
        return api.call("POST", "/trade/place", {"account_id": account, "action": side, "order_type": "Market",
                                                 "time_in_force": "Day", "symbol": symbol, **size})

    def sell(symbol: str):
        return lambda qty: send(symbol, "SELL", units=float(qty))

    if not yes(f"\nREAL MONEY. Buy {SPEND} USD of {STOCK} stock?"):
        return "SKIPPED by you"
    try:
        return round_trip(api, account, STOCK, lambda: send(STOCK, "BUY", notional_value=str(SPEND)), sell(STOCK))
    except Refused as e:
        first = f"part of a share refused ({e})"
    print(f"  {first}")
    if not yes(f"REAL MONEY. Buy 1 whole share of {CHEAP_STOCK} (Ford) instead? Say no if it costs over {MAX_SHARE} USD."):
        return first
    return round_trip(api, account, CHEAP_STOCK, lambda: send(CHEAP_STOCK, "BUY", units=1), sell(CHEAP_STOCK)) + f"; {first}"


def attempt(what, *args) -> str:
    try:
        return what(*args)
    except Refused as e:
        return f"REFUSED: {e}"
    except Unknown as e:
        return f"NO CLEAR ANSWER ({e}). An order may have gone through: look in Coinbase before running this again."


def main() -> None:
    print("Your SnapTrade keys stay on this screen: they aren't shown, saved or sent anywhere but SnapTrade.")
    api = Api(input("Client ID: ").strip(), getpass.getpass("Consumer key (hidden as you paste): ").strip())
    report = []
    try:
        for b in api.call("GET", "/brokerages"):
            if b.get("slug") == "COINBASE":
                report.append(f"SnapTrade says Coinbase: trading {b.get('allows_trading')}, part shares {b.get('allows_fractional_units')}")
        names = {i["symbol"] for i in api.call("GET", "/brokerages/COINBASE/instruments").get("instruments", [])}
        report.append(f"SnapTrade's list for Coinbase: {len(names)} items, {STOCK} {'IS' if STOCK in names else 'is NOT'} on it")
    except (Refused, Unknown) as e:
        report.append(f"SnapTrade's list for Coinbase: not available ({e})")

    connect(api)
    accounts = coinbase_accounts(api)
    if not accounts:
        link(api)
        accounts = coinbase_accounts(api)
    report.append(f"Coinbase accounts Osprey can see: {len(accounts)}")
    cash = []
    for n, a in enumerate(accounts, 1):
        cash.append(cash_of(api, a["id"]))
        held = ", ".join(f"{v:.2f} {c}" for c, v in cash[-1].items() if v) or "none"
        report.append(f"  {n}. {a.get('display_name') or 'no name'} ({a.get('kind')}, {a.get('raw_type') or 'no type'}, {a['allows']}): cash {held}")
    print("\n".join(["", *report]))

    if accounts:
        rich = max(range(len(accounts)), key=lambda i: max(cash[i].get("USD", 0), cash[i].get("USDC", 0)))
        report.append("Crypto: " + attempt(crypto, api, accounts[rich]["id"], cash[rich]))
        n = rich + 1
        if len(accounts) > 1:
            n = int(input(f"\nWhich account number holds your stocks? (1 to {len(accounts)}) ") or n)
        report.append(f"Stocks (account {n}): " + attempt(stock, api, accounts[n - 1]["id"]))

    print("\n----- COPY FROM HERE (no keys in it) -----\n" + "\n".join(report) + "\n----- TO HERE -----")
    if input("\nDelete the test connection now? Keep it if stocks still need a run. y/N: ").strip().lower() == "y":
        api.user = {"userId": api.user["userId"]}
        api.call("DELETE", "/snapTrade/deleteUser")
        os.remove(STATE)
        print("Deleted.")


if __name__ == "__main__":
    try:
        main()
    except (Refused, Unknown) as e:
        sys.exit(f"\nStopped: {e}")
    except (KeyboardInterrupt, EOFError):
        sys.exit("\nStopped by you.")
