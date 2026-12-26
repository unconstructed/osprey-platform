"""SnapTrade's API (api.snaptrade.com): the calls behind a customer's own broker (brokerlinks.py). Only this file talks
to it. Each request is signed with Osprey's consumer key; a customer's calls also carry their own SnapTrade user and
its secret in the URL, so neither a URL nor SnapTrade's answer is ever logged or shown. Tests: an httpx mock transport.
"""

import base64
import hashlib
import hmac
import json
import logging
import time
from dataclasses import dataclass, field
from typing import Any, Literal
from urllib.parse import quote, urlencode

import httpx

from .broker import BrokerError

log = logging.getLogger(__name__)

URL = "https://api.snaptrade.com"
TIMEOUT = 20


@dataclass(frozen=True)
class SnapUser:
    user_id: str
    secret: str = field(repr=False)


def signature(consumer_key: str, path: str, query: str, body: Any) -> str:
    """SnapTrade's request signature: HMAC-SHA256 over the body, path and query as sorted, compact JSON."""
    signed = json.dumps({"content": body, "path": path, "query": query}, separators=(",", ":"), sort_keys=True)
    return base64.b64encode(hmac.new(consumer_key.encode(), signed.encode(), hashlib.sha256).digest()).decode()


def _reason(r: httpx.Response, user: SnapUser | None) -> str:
    try:
        got = r.json()
    except ValueError:
        got = None
    said = str(got.get("detail") or got.get("message") or "") if isinstance(got, dict) else ""
    if not said or (user is not None and (user.secret in said or user.user_id in said)):
        return "It gave no reason."
    return f"It said: {said[:200].rstrip('.')}."


class SnapTrade:
    def __init__(self, client_id: str, consumer_key: str, client: httpx.Client | None = None) -> None:
        self._id, self._key = client_id, consumer_key
        self._http = client or httpx.Client(timeout=TIMEOUT)

    def _call(self, method: str, path: str, user: SnapUser | None = None, body: Any = None, *,
              say: bool = False, **query: str) -> Any:
        """`say`: a refusal's message is SnapTrade's own reason, for the customer (a stock order)."""
        who = {"userId": user.user_id, "userSecret": user.secret} if user else {}
        q = urlencode({"clientId": self._id, "timestamp": int(time.time()), **who, **query})
        headers = {"Signature": signature(self._key, path, q, body), "Content-Type": "application/json"}
        what = path.split("/")[1]  # a path holds ids: only its first word is logged
        try:
            r = self._http.request(method, f"{URL}{path}?{q}", headers=headers,
                                   content=json.dumps(body) if body else None)
        except httpx.HTTPError as e:
            log.warning("snaptrade %s %s: %s", method, what, type(e).__name__)
            raise BrokerError(0, "Your broker can't be reached right now. Try again in a minute.") from None
        if r.is_error:
            log.warning("snaptrade %s %s: %s", method, what, r.status_code)
            if say and r.status_code < 500:
                raise BrokerError(r.status_code, _reason(r, user))
            raise BrokerError(r.status_code, "Your broker's connection didn't answer as expected. Try again in a "
                                             "minute.")
        try:
            return r.json() if r.content else None
        except ValueError:
            raise BrokerError(502, "Your broker's answer couldn't be read. Try again in a minute.") from None

    def brokerages(self) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = self._call("GET", "/brokerages")
        return out

    def register(self, user_id: str) -> SnapUser:
        made = self._call("POST", "/snapTrade/registerUser", body={"userId": user_id})
        return SnapUser(made["userId"], made["userSecret"])

    def delete_user(self, user_id: str) -> None:
        self._call("DELETE", "/snapTrade/deleteUser", userId=user_id)

    def connect_url(self, user: SnapUser, broker: str, reconnect: str | None = None) -> str:
        """SnapTrade's connect page for one broker, with trading allowed. It works for about 5 minutes."""
        body = {"broker": broker, "connectionType": "trade"} | ({"reconnect": reconnect} if reconnect else {})
        return str(self._call("POST", "/snapTrade/login", user, body)["redirectURI"])

    def connections(self, user: SnapUser) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = self._call("GET", "/authorizations", user)
        return out

    def disconnect(self, user: SnapUser, connection_id: str) -> None:
        self._call("DELETE", f"/connection/{quote(connection_id, safe='')}", user)

    def accounts(self, user: SnapUser, connection_id: str) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = self._call("GET", f"/connections/{quote(connection_id, safe='')}/accounts",
                                               user)["results"]
        return out

    def balances(self, user: SnapUser, account_id: str) -> dict[str, Any]:
        out: dict[str, Any] = self._call("GET", f"/accounts/{quote(account_id, safe='')}/balances/v2", user)
        return out

    def positions(self, user: SnapUser, account_id: str) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = self.positions_page(user, account_id)["results"]
        return out

    def positions_page(self, user: SnapUser, account_id: str) -> dict[str, Any]:
        """`results`, and `data_freshness.as_of`: when SnapTrade read them at the broker."""
        out: dict[str, Any] = self._call("GET", f"/accounts/{quote(account_id, safe='')}/positions/all", user)
        return out

    def transactions(self, user: SnapUser, account_id: str, types: str, limit: int) -> list[dict[str, Any]]:
        """What happened in the account, newest first, whoever did it. SnapTrade reads it about once a day."""
        out: list[dict[str, Any]] = self._call("GET", f"/accounts/{quote(account_id, safe='')}/transactions", user,
                                               type=types, limit=str(limit))["data"]
        return out

    def place(self, user: SnapUser, order: dict[str, Any]) -> dict[str, Any]:
        """Sends a stock order to the broker. Real money."""
        out: dict[str, Any] = self._call("POST", "/trade/place", user, order, say=True)
        return out

    def crypto_pairs(self, user: SnapUser, account_id: str, base: str) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = self._call("GET", self._pairs(account_id), user, base=base)["items"]
        return out

    def crypto_quote(self, user: SnapUser, account_id: str, pair: str) -> dict[str, Any]:
        """`bid` and `ask` of a pair such as BTC-USDC."""
        out: dict[str, Any] = self._call("GET", f"{self._pairs(account_id)}/{quote(pair, safe='')}/quote", user)
        return out

    def crypto_preview(self, user: SnapUser, account_id: str, order: dict[str, Any]) -> dict[str, Any]:
        """What the broker would charge for a crypto order (`estimated_fee`). Sends nothing."""
        out: dict[str, Any] = self._call("POST", f"/accounts/{quote(account_id, safe='')}/trading/crypto/preview",
                                         user, order)
        return out

    def place_crypto(self, user: SnapUser, account_id: str, order: dict[str, Any]) -> dict[str, Any]:
        """Sends a crypto order to the broker. Real money."""
        out: dict[str, Any] = self._call("POST", f"/accounts/{quote(account_id, safe='')}/trading/crypto", user,
                                         order, say=True)
        return out

    @staticmethod
    def _pairs(account_id: str) -> str:
        return f"/accounts/{quote(account_id, safe='')}/trading/instruments/cryptocurrencyPairs"

    def order(self, user: SnapUser, account_id: str, brokerage_order_id: str) -> dict[str, Any]:
        out: dict[str, Any] = self._call(
            "GET", f"/accounts/{quote(account_id, safe='')}/orders/{quote(brokerage_order_id, safe='')}", user)
        return out

    def orders(self, user: SnapUser, account_id: str, which: Literal["recent", "all"]) -> list[dict[str, Any]]:
        """Orders of any status, whoever placed them: `recent` the last 24 hours, read live; `all` the last 30 days,
        perhaps a little old."""
        only = {"only_executed": "false"} if which == "recent" else {}
        out: list[dict[str, Any]] = self._call("GET", f"/accounts/{quote(account_id, safe='')}/orders/{which}", user,
                                               say=False, **only)["results"]
        return out
