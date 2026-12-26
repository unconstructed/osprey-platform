#!/usr/bin/env python3
"""Can one Coinbase login hold and trade both crypto and stocks from an outside app? (owner, 2026-12-25)

    curl -fsSL https://raw.githubusercontent.com/unconstructed/osprey-platform/<commit>/deploy/devbox/coinbase-test.py \
      -o /tmp/coinbase-test.py && python3 /tmp/coinbase-test.py

A one-off test with the owner's own accounts, through SnapTrade's API (api.snaptrade.com). Not part of the app: nothing
here touches Osprey's database, wallet or .env. It asks for the SnapTrade keys on the screen and never saves or prints
them. REAL MONEY: each trade is about 5 USD and is sent only after you type YES. An order is sent once and never tried
again by itself. It sells only what it just bought.

The connection (a SnapTrade user made for this test, and its secret) is kept in ~/.osprey-coinbase-test.json, readable
by you only, until both halves have had an answer. Then the last question deletes it. Words after the command:
"stocks" skips Bitcoin, "new" starts with a new Coinbase sign-in, "delete" only removes the saved connection.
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
DOLLARS = ("USD", "USDC")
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
        signed = json.dumps({"content": body, "path": path, "query": q}, separators=(",", ":"), sort_keys=True)
        digest = hmac.new(self.consumer_key.encode(), signed.encode(), hashlib.sha256).digest()
        data = json.dumps(body).encode() if body else None
        req = urllib.request.Request(f"{HOST}{path}?{q}", method=method, data=data)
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
    return input(f"{question} Type YES to do it, or press Enter to skip: ").strip().upper() == "YES"


def choose(question: str, options: dict):
    """Asks until the answer is one of the options."""
    while (answer := input(question).strip()) not in options:
        print("  Please type " + " or ".join(options) + ".")
    return options[answer]


def connect(api: Api) -> None:
    """Uses the SnapTrade user saved by the last run, or makes one for this test."""
    if os.path.exists(STATE):
        with open(STATE) as f:
            api.user = json.load(f)
        return
    made = api.call("POST", "/snapTrade/registerUser", {"userId": f"osprey-test-{int(time.time())}"})
    api.user = {"userId": made["userId"], "userSecret": made["userSecret"]}
    with os.fdopen(os.open(STATE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
        json.dump(api.user, f)


def link(api: Api) -> None:
    where = api.call("POST", "/snapTrade/login", {"broker": "COINBASE", "connectionType": "trade"})
    print("\nOpen this link in your browser and sign in to Coinbase (it works for a few minutes, don't share it).")
    print("If Coinbase asks what to share, include your cash and, if it's listed, your stock account.\n")
    print(where["redirectURI"])
    input("\nPress Enter once it says you're connected. ")


def forget(api: Api) -> None:
    api.user = {"userId": api.user["userId"]}
    api.call("DELETE", "/snapTrade/deleteUser")
    os.remove(STATE)
    print("The saved Coinbase connection is deleted.")


def coinbase_accounts(api: Api) -> list:
    """Every account behind the Coinbase connection. (SnapTrade closed the older GET /accounts to new customers.)"""
    found = []
    for c in api.call("GET", "/authorizations"):
        if c["brokerage"]["slug"] == "COINBASE" and not c.get("disabled"):
            for a in api.call("GET", f"/connections/{c['id']}/accounts")["results"]:
                found.append({**a, "allows": c.get("type")})
    return found


def money_in(api: Api, account: str) -> tuple:
    """(dollars and USDC, how many other holdings, what went wrong). A new connection can take a moment to load."""
    cash, others, wrong = {}, 0, ""
    for wait in (0, 5, 10, 15):
        time.sleep(0 if HOST.startswith("http://127.") else wait)
        try:
            held = api.call("GET", f"/accounts/{account}/balances/v2")["cash"] or []
            positions = api.call("GET", f"/accounts/{account}/positions/all")["results"]
        except (Refused, Unknown) as e:
            wrong = str(e)
            continue
        cash, others, wrong = {c["currency"]: Decimal(str(c["amount"])) for c in held}, 0, ""
        for p in positions:  # USDC may be listed as a coin instead of cash
            what = p["instrument"]
            code = (what.get("raw_symbol") or what.get("symbol") or what.get("code") or "?").split("-")[0]
            if code in DOLLARS:
                cash[code] = max(cash.get(code, Decimal(0)), Decimal(str(p.get("units") or 0)))
            else:
                others += 1
        if any(cash.values()) or others:
            break
    return cash, others, wrong


def stock_check(api: Api, account: str) -> str:
    """Asks about Apple stock in this account without sending an order, so it works when the market is closed too."""
    try:
        hits = api.call("POST", f"/accounts/{account}/symbols", {"substring": STOCK})
        listed = f"{STOCK} {'IS' if any(h.get('raw_symbol') == STOCK for h in hits) else 'is NOT'} on SnapTrade's list"
    except (Refused, Unknown) as e:
        listed = f"SnapTrade's list can't be read ({e})"
    try:
        apple = api.call("GET", f"/symbols/{STOCK}")["id"]
        order = {"account_id": account, "action": "BUY", "universal_symbol_id": apple, "order_type": "Market",
                 "time_in_force": "Day", "notional_value": str(SPEND)}
        api.call("POST", "/trade/impact", order)
        return f"{listed}; practice order accepted"
    except (Refused, Unknown) as e:
        return f"{listed}; practice order refused ({e})"


def stock_door(api: Api, accounts: list) -> str:
    """Does Coinbase take a stock order from here at all? Sends one that can't fill, then cancels it."""
    if not yes(f"\nTEST ORDER. Ask to buy 1 share of {CHEAP_STOCK} (Ford) at 1 USD, then cancel it? "
               "It can't fill, because Ford costs far more."):
        return "SKIPPED by you"
    answers = []
    for n, a in enumerate(accounts, 1):
        want = {"account_id": a["id"], "action": "BUY", "order_type": "Limit", "price": 1, "units": 1,
                "time_in_force": "Day", "symbol": CHEAP_STOCK}
        try:
            order = api.call("POST", "/trade/place", want)
        except Refused as e:
            answers.append(f"account {n} REFUSED ({e})")
            continue
        number, status = order["brokerage_order_id"], order.get("status")
        time.sleep(0 if HOST.startswith("http://127.") else 5)
        try:  # Coinbase may take an order and turn it down a moment later
            status = api.call("GET", f"/accounts/{a['id']}/orders/{number}").get("status") or status
        except (Refused, Unknown):
            pass
        if status in DEAD:
            answers.append(f"account {n} took it, then {status}")
            continue
        try:
            api.call("POST", f"/accounts/{a['id']}/trading/cancel", {"brokerage_order_id": number})
        except (Refused, Unknown) as e:
            return f"account {n} ACCEPTED it ({status}), but cancelling failed ({e}). Cancel the Ford one in Coinbase."
        return f"account {n} ACCEPTED it ({status}), then cancelled it"
    return "; ".join(answers)


def settle(api: Api, account: str, order: dict) -> tuple:
    """Waits up to a minute for an order to finish: (status, how much filled, at what price)."""
    o = order
    for _ in range(12):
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
    pay = next((c for c in DOLLARS if cash.get(c, 0) >= SPEND + 1), None)
    if not pay:
        print(f"\nSnapTrade can't see {SPEND + 1} dollars here. In Coinbase, is your money in US dollars or in USDC?")
        pay = choose("Type 1 for US dollars, 2 for USDC, or 0 to skip: ", {"1": "USD", "2": "USDC", "0": ""})
        if not pay:
            return "SKIPPED: SnapTrade can't see enough dollars or USDC"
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
    if not yes(f"REAL MONEY. Buy 1 share of {CHEAP_STOCK} (Ford) instead? Skip it if a share is over {MAX_SHARE} USD."):
        return f"REFUSED: {first}"
    whole = round_trip(api, account, CHEAP_STOCK, lambda: send(CHEAP_STOCK, "BUY", units=1), sell(CHEAP_STOCK))
    return f"{whole}; {first}"


def attempt(what, *args) -> str:
    try:
        return what(*args)
    except Refused as e:
        return f"REFUSED: {e}"
    except Unknown as e:
        return f"NO CLEAR ANSWER ({e}). An order may have gone through: look in Coinbase before running this again."


def main() -> None:
    words = set(sys.argv[1:])
    if words - {"new", "stocks", "delete"}:
        sys.exit("The words I know are: new, stocks, delete.")
    if "delete" in words and not os.path.exists(STATE):
        sys.exit("There is no saved connection to delete.")
    print("Your SnapTrade keys stay on this screen: they aren't shown, saved or sent anywhere but SnapTrade.")
    api = Api(input("Client ID: ").strip(), getpass.getpass("Consumer key (hidden as you paste): ").strip())
    if words & {"new", "delete"} and os.path.exists(STATE):
        connect(api)
        forget(api)
    if "delete" in words:
        return
    connect(api)
    accounts = coinbase_accounts(api)
    if not accounts:
        link(api)
        accounts = coinbase_accounts(api)

    print("\nReading your account. This can take a minute.")
    report = [f"Coinbase accounts Osprey can see: {len(accounts)}"]
    cash = []
    for n, a in enumerate(accounts, 1):
        held, others, wrong = money_in(api, a["id"])
        cash.append(held)
        money = ", ".join(f"{v:.2f} {c}" for c, v in held.items() if v) or "no dollars or USDC"
        kind = f"{a.get('kind')}, {a.get('raw_type') or 'no type'}, {a['allows']}"
        report.append(f"  {n}. {a.get('display_name') or 'no name'} ({kind}): "
                      + (f"money can't be read ({wrong})" if wrong else f"{money}, {others} other holdings"))
        report.append(f"     Stocks: {stock_check(api, a['id'])}")
    print("\n".join(["", *report]))

    coin = door = shares = "SKIPPED: no Coinbase account is connected"
    if accounts:
        rich = max(range(len(accounts)), key=lambda i: max(cash[i].get(c, 0) for c in DOLLARS))
        coin = "SKIPPED: stocks only" if "stocks" in words else attempt(crypto, api, accounts[rich]["id"], cash[rich])
        door = attempt(stock_door, api, accounts)
        if not market_open(datetime.now(ZoneInfo("America/New_York"))):
            shares = "SKIPPED: the stock market is closed. Run this again on a weekday, 9:30 AM to 4 PM New York time"
        else:
            n = 0
            if len(accounts) > 1:
                numbers = {str(i + 1): i for i in range(len(accounts))}
                n = choose("\nWhich account number above is for stocks? If you can't tell, type 1: ", numbers)
            shares = f"account {n + 1}, " + attempt(stock, api, accounts[n]["id"])
    report += [f"Crypto: {coin}", f"Stock order that can't fill: {door}", f"Stock trade of {SPEND} USD: {shares}"]

    print("\n----- COPY FROM HERE (no keys in it) -----\n" + "\n".join(report) + "\n----- TO HERE -----")
    if any(word in answer for answer in (coin, shares) for word in ("SKIPPED", "NO CLEAR ANSWER")):
        print("\nThe Coinbase connection is saved, so you won't have to sign in next time. To delete it instead, run:")
        print("python3 /tmp/coinbase-test.py delete")
    elif choose("\nBoth parts are tested. Disconnect this test from Coinbase? Type 1 for yes or 2 for no: ",
                {"1": True, "2": False}):
        forget(api)


if __name__ == "__main__":
    try:
        main()
    except (Refused, Unknown) as e:
        sys.exit(f"\nStopped: {e}")
    except (KeyboardInterrupt, EOFError):
        sys.exit("\nStopped by you.")
