"""Real money for crypto: CoW Protocol on Base, the exchange every swap goes through.

A swap is an order, not a transaction. Osprey's key signs "sell exactly this much of one coin for at least that much
of the other, paid into this wallet, within two minutes" (EIP-712), and posts it. CoW's solvers compete to fill it and
pay the network fee; the best offer wins. CoW's settlement contract moves the coins only against an order the wallet
signed, through the relayer the wallet approved. An order nobody fills in time moved nothing.

- Order: what is signed (typed_data), with its digest and UID worked out here before anything is signed. The chain is
  then asked what became of that UID (chain.Chain.trade), never CoW's server.
- floor(): the least the wallet takes: Coinbase's price less REAL_MONEY_CRYPTO_MAX_GAP_PCT, and NETWORK_USD for the
  network fee, which comes out of the price (a small order's share of it is big).
- Cow.post(): places a signed order. An order can't be placed twice, so an unclear answer is simply tried again.
- Cow.fee(): what CoW took out of a filled order (network and protocol fee), to show it. Cow.prices(): coins' prices
  as CoW sees them (check.py and liquidity.py).

The API is x402.cow.fi, CoW's address for servers (api.cow.fi answers cloud servers only with 429; seen on the box
2026-12-26). Orders, their state and coin prices are free there, at 5 requests a second; quotes cost money, so Osprey
asks for none.

Every order carries the same appData (APP_DATA: Osprey's name, nothing else), so Privy's policy can refuse any order
with hooks or a partner fee in it. It also makes Osprey's orders recognisable to anyone.
"""

import logging
import time
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

import httpx
from eth_abi import encode

from ..config import get_settings
from . import calldata as cd
from .coins import CASH, CHAIN_ID, RealCoin, by_coin

log = logging.getLogger(__name__)

API = "https://x402.cow.fi/base/api/v1"
TIMEOUT = httpx.Timeout(10.0, connect=5.0)
PAUSE = 0.25  # seconds between two price requests (CoW allows 5 a second)
NETWORK_USD = Decimal("0.05")
APP_DATA = '{"appCode":"Osprey","metadata":{},"version":"1.3.0"}'
APP_HASH = "0x" + cd.keccak(APP_DATA.encode()).hex()
DOMAIN = {"name": "Gnosis Protocol", "version": "v2", "chainId": CHAIN_ID, "verifyingContract": cd.SETTLEMENT}
DOMAIN_FIELDS = (("name", "string"), ("version", "string"), ("chainId", "uint256"), ("verifyingContract", "address"))
ORDER_FIELDS = (("sellToken", "address"), ("buyToken", "address"), ("receiver", "address"), ("sellAmount", "uint256"),
                ("buyAmount", "uint256"), ("validTo", "uint32"), ("appData", "bytes32"), ("feeAmount", "uint256"),
                ("kind", "string"), ("partiallyFillable", "bool"), ("sellTokenBalance", "string"),
                ("buyTokenBalance", "string"))
PRIMARY = "Order"
TYPES = {"EIP712Domain": [{"name": n, "type": t} for n, t in DOMAIN_FIELDS],
         PRIMARY: [{"name": n, "type": t} for n, t in ORDER_FIELDS]}
# CoW's refusals that pass by themselves: its node hasn't seen the approval or the deposit yet.
NOT_YET = frozenset({"InsufficientAllowance", "InsufficientBalance"})


class CowError(Exception):
    """CoW didn't take the order, or gave no answer: a plain sentence. `final`: it was refused and never will be
    filled; otherwise the same order may be posted again."""

    def __init__(self, message: str, final: bool = False) -> None:
        super().__init__(message)
        self.message = message
        self.final = final


def _struct(name: str, fields: tuple[tuple[str, str], ...], values: dict[str, Any]) -> bytes:
    """EIP-712's hashStruct for a struct of plain fields (strings hashed)."""
    kind = f"{name}({','.join(f'{t} {n}' for n, t in fields)})"
    types = ["bytes32" if t == "string" else t for _, t in fields]
    data = [cd.keccak(values[n].encode()) if t == "string" else
            cd.from_hex(values[n]) if t == "bytes32" else int(values[n]) if t.startswith("uint") else values[n]
            for n, t in fields]
    return cd.keccak(cd.keccak(kind.encode()) + encode(types, data))


SEPARATOR = _struct("EIP712Domain", DOMAIN_FIELDS, DOMAIN)  # check.py compares it with the settlement contract's


@dataclass(frozen=True)
class Order:
    """Sell exactly `sell_amount` of `sell` for at least `least` of `buy` (base units), into `wallet`, all or nothing,
    until `valid_to` (unix seconds)."""

    sell: RealCoin
    buy: RealCoin
    sell_amount: int
    least: int
    wallet: str
    valid_to: int

    def message(self) -> dict[str, Any]:
        return {"sellToken": cd.checksum(self.sell.address), "buyToken": cd.checksum(self.buy.address),
                "receiver": cd.checksum(self.wallet), "sellAmount": str(self.sell_amount),
                "buyAmount": str(self.least), "validTo": self.valid_to, "appData": APP_HASH, "feeAmount": "0",
                "kind": "sell", "partiallyFillable": False, "sellTokenBalance": "erc20", "buyTokenBalance": "erc20"}

    def typed_data(self) -> dict[str, Any]:
        return {"types": TYPES, "primary_type": PRIMARY, "domain": DOMAIN, "message": self.message()}

    def digest(self) -> bytes:
        """What the signature signs."""
        return cd.keccak(b"\x19\x01" + SEPARATOR + _struct(PRIMARY, ORDER_FIELDS, self.message()))

    def uid(self) -> str:
        """The order's ID everywhere: its digest, its owner and its end."""
        return "0x" + (self.digest() + cd.from_hex(self.wallet) + self.valid_to.to_bytes(4, "big")).hex()


def cash() -> RealCoin:
    found = by_coin(CASH)
    assert found is not None
    return found


def floor(sell: RealCoin, buy: RealCoin, sell_amount: int, price: Decimal) -> int:
    """The least of `buy` to take for `sell_amount` of `sell`, at `price` (Coinbase's, of whichever isn't the cash).
    0 when the order is too small to be worth its network fee: never signed."""
    one = Decimal(1)
    worth = Decimal(sell_amount) / 10**sell.decimals * (one if sell.coin == CASH else price)
    least = worth * (1 - Decimal(str(get_settings().real_money_crypto_max_gap_pct)) / 100) - NETWORK_USD
    return max(int(least / (one if buy.coin == CASH else price) * 10**buy.decimals), 0)


def gap_pct(prices: Mapping[str, Decimal], coin: str, coinbase: Decimal) -> Decimal | None:
    """How far CoW's price of a coin is from Coinbase's, in percent (above: +), or None when CoW has none."""
    mine = prices.get(coin)
    return None if mine is None else (mine / coinbase - 1) * 100


class Cow:
    """CoW's order book on Base. `client` is for tests (an httpx.MockTransport over a FakeCow)."""

    def __init__(self, client: httpx.Client | None = None, sleep: Callable[[float], None] = time.sleep) -> None:
        self._client = client or httpx.Client(timeout=TIMEOUT, headers={"User-Agent": "osprey"})
        self._sleep = sleep

    def post(self, order: Order, signature: str) -> None:
        """Places the order. CowError unless CoW has it now."""
        body = {**order.message(), "appData": APP_DATA, "appDataHash": APP_HASH, "from": cd.checksum(order.wallet),
                "signingScheme": "eip712", "signature": signature}
        r = self._ask("POST", "/orders", body)
        if r.status_code in (200, 201):
            return
        kind = _error_type(r)
        if kind == "DuplicatedOrder":  # an earlier try arrived
            return
        log.warning("cow orders: HTTP %s %s", r.status_code, kind or "")
        if r.status_code == 429 or r.status_code >= 500 or kind in NOT_YET:
            raise CowError("The exchange on Base is busy right now.")
        raise CowError("The exchange on Base didn't take the order, so nothing was swapped.", final=True)

    def fee(self, order_uid: str) -> tuple[int, str] | None:
        """(amount, token) that CoW took out of a filled order, or None when it doesn't say (yet)."""
        try:
            r = self._ask("GET", f"/orders/{order_uid}")
            said = r.json() if r.status_code == 200 else {}
            if said["status"] != "fulfilled":
                return None
            return int(said["executedFee"]), cd.address(said["executedFeeToken"])
        except (CowError, ValueError, TypeError, KeyError, AttributeError, cd.Refused):
            return None

    def prices(self, coins: Iterable[RealCoin]) -> dict[str, Decimal]:
        """Each whole coin's price in USDC as CoW sees it; a coin it has no price for is left out."""
        dollar, out = self._native(cash()), dict[str, Decimal]()
        for c in coins:
            self._sleep(PAUSE)
            mine = self._native(c)
            if mine and dollar:
                out[c.coin] = mine / dollar
        return out

    def _native(self, coin: RealCoin) -> Decimal | None:
        """A whole coin in ETH, or None when nobody trades it."""
        r = self._ask("GET", f"/token/{coin.address}/native_price")
        if r.status_code == 429 or r.status_code >= 500:
            raise CowError("The exchange on Base is busy right now.")
        try:
            return Decimal(str(r.json()["price"])) * 10**coin.decimals / 10**18 if r.status_code == 200 else None
        except (ValueError, TypeError, KeyError, ArithmeticError):
            return None

    def _ask(self, method: str, path: str, body: dict[str, Any] | None = None) -> httpx.Response:
        try:
            return self._client.request(method, API + path, json=body)
        except httpx.HTTPError as e:
            log.warning("cow %s: %s", path.split("/")[1], type(e).__name__)
            raise CowError("The exchange on Base can't be reached right now.") from None


def _error_type(r: httpx.Response) -> str | None:
    """CoW's error name (like 'InsufficientBalance'), never its message."""
    try:
        kind = r.json().get("errorType")
    except (ValueError, AttributeError):
        return None
    return kind if isinstance(kind, str) and kind.isalnum() and len(kind) <= 64 else None
