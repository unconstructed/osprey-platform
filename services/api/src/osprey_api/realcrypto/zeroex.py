"""Real money for crypto: 0x's Swap API (v2, the AllowanceHolder flow) on Base mainnet, and the checks a quote must
pass before Osprey's key signs it.

- quote(): GET https://api.0x.org/swap/allowance-holder/quote with chainId 8453, the sell and buy tokens, the sell
  amount, taker = the owner's wallet and slippageBps (at most REAL_MONEY_CRYPTO_SLIPPAGE_BPS). No fee fields: Osprey
  charges no fee. Headers 0x-api-key (ZEROX_API_KEY) and 0x-version: v2. 5 s to connect, 10 s to read.
- price(): the same at /price, with no transaction (the liquidity check uses it; nothing is signed).
- validate(): the quote's transaction, decoded in full (calldata.check_swap), its Settler one of the registry's, and
  its price within REAL_MONEY_CRYPTO_MAX_GAP_PCT of Coinbase's, its minimum within the gap plus the slippage. 0x's
  own allowance spender, when it names one, must be AllowanceHolder.

Errors are ZeroExError("quote_failed" or "no_liquidity") with a plain sentence, raised without the URL, the headers
or 0x's own words. The quote's JSON field names are from 0x's docs (api.0x.org isn't reachable from where this was
built); anything missing or odd is refused, and the dry run's captured quotes confirm them.
"""

import logging
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

import httpx

from ..config import get_settings
from . import calldata as cd
from .coins import CASH, CHAIN_ID, RealCoin, by_coin

log = logging.getLogger(__name__)

API = "https://api.0x.org"
QUOTE = "/swap/allowance-holder/quote"
PRICE = "/swap/allowance-holder/price"
TIMEOUT = httpx.Timeout(10.0, connect=5.0)
UNREADABLE = "0x sent an answer Osprey can't read."


class ZeroExError(Exception):
    """0x couldn't give a quote: a code and a plain sentence (never the key or the URL)."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


@dataclass(frozen=True)
class Want:
    """One swap Osprey wants: `sell_amount` of `sell` (base units) for `buy`, into `wallet`, checked against Coinbase's
    prices (USDC is 1) with at most `slippage_bps`."""

    sell: RealCoin
    buy: RealCoin
    sell_amount: int
    wallet: str
    sell_usd: Decimal
    buy_usd: Decimal
    slippage_bps: int

    @classmethod
    def buy_coin(cls, coin: RealCoin, usdc_amount: int, wallet: str, price: Decimal, slippage_bps: int) -> "Want":
        return cls(_cash(), coin, usdc_amount, wallet, Decimal(1), price, slippage_bps)

    @classmethod
    def sell_coin(cls, coin: RealCoin, amount: int, wallet: str, price: Decimal, slippage_bps: int) -> "Want":
        return cls(coin, _cash(), amount, wallet, price, Decimal(1), slippage_bps)

    def slippage(self) -> int:
        """The slippage asked of 0x: the one wanted, never above REAL_MONEY_CRYPTO_SLIPPAGE_BPS."""
        return max(0, min(int(self.slippage_bps), int(get_settings().real_money_crypto_slippage_bps)))


def _cash() -> RealCoin:
    cash = by_coin(CASH)
    assert cash is not None
    return cash


@dataclass(frozen=True)
class Quote:
    sell_token: str
    buy_token: str
    sell_amount: int
    buy_amount: int  # what 0x expects the wallet to get
    tx: cd.Tx  # what Osprey's key would sign, once validated
    spender: str | None  # issues.allowance.spender: who 0x says needs the allowance
    fee_amount: int  # fees.zeroExFee, if 0x charges one (0 when none)
    fee_token: str | None


@dataclass(frozen=True)
class Price:
    sell_amount: int
    buy_amount: int
    fee_amount: int
    fee_token: str | None


@dataclass(frozen=True)
class Checked:
    """A quote that passed every check: what to sign and what it should do."""

    tx: cd.Tx
    settler: str
    sell_amount: int
    buy_amount: int
    min_out: int  # enforced on chain by the Settler
    gap_pct: Decimal
    worst_pct: Decimal
    fee_amount: int
    fee_token: str | None


class ZeroEx:
    """0x's Swap API. `client` is for tests (an httpx.MockTransport over a FakeZeroEx)."""

    def __init__(self, api_key: str, client: httpx.Client | None = None) -> None:
        self._client = client or httpx.Client(base_url=API, timeout=TIMEOUT)
        self._headers = {"0x-api-key": api_key, "0x-version": "v2"}

    def __repr__(self) -> str:
        return "ZeroEx()"

    def _get(self, path: str, params: dict[str, str]) -> dict[str, Any]:
        try:
            r = self._client.get(path, params=params, headers=self._headers)
        except httpx.TimeoutException:
            log.warning("0x %s: timeout", path)
            raise ZeroExError("quote_failed", "0x didn't answer in time.") from None
        except httpx.HTTPError as e:
            log.warning("0x %s: %s", path, type(e).__name__)
            raise ZeroExError("quote_failed", "0x can't be reached right now.") from None
        if r.status_code != 200:
            log.warning("0x %s: HTTP %s", path, r.status_code)
            raise ZeroExError("quote_failed", _status_message(r.status_code))
        try:
            body = r.json()
        except ValueError:
            body = None
        if not isinstance(body, dict):
            raise ZeroExError("quote_failed", UNREADABLE)
        if body.get("liquidityAvailable") is not True:
            raise ZeroExError("no_liquidity", "There isn't enough to trade on Base for this swap right now.")
        return body

    def _params(self, sell: RealCoin, buy: RealCoin, sell_amount: int) -> dict[str, str]:
        if sell_amount <= 0 or sell.address == buy.address:
            raise ZeroExError("quote_failed", "There's nothing to swap.")
        return {"chainId": str(CHAIN_ID), "sellToken": sell.address, "buyToken": buy.address,
                "sellAmount": str(sell_amount)}

    def quote(self, want: Want) -> Quote:
        """A firm quote for `want`, with the transaction to sign (validate it first)."""
        params = {**self._params(want.sell, want.buy, want.sell_amount), "taker": cd.address(want.wallet),
                  "slippageBps": str(want.slippage())}
        return parse_quote(self._get(QUOTE, params))

    def price(self, sell: RealCoin, buy: RealCoin, sell_amount: int) -> Price:
        """An indicative price, with no transaction (for the liquidity check)."""
        body = self._get(PRICE, self._params(sell, buy, sell_amount))
        fee_amount, fee_token = _fee(body)
        return Price(_amount(body.get("sellAmount")), _amount(body.get("buyAmount")), fee_amount, fee_token)


def _status_message(status: int) -> str:
    if status in (401, 403):
        return "0x refused Osprey's API key."
    if status == 429:
        return "0x is busy right now (rate limit)."
    if 400 <= status < 500:
        return "0x has no quote for this swap right now."
    return "0x had a problem. Try again in a minute."


def _amount(value: Any) -> int:
    """A token amount: 0x sends them as whole-number text."""
    if not isinstance(value, str) or not value.isdigit():
        raise ZeroExError("quote_failed", UNREADABLE)
    return int(value)


def _fee(body: dict[str, Any]) -> tuple[int, str | None]:
    fees = body.get("fees")
    fee = fees.get("zeroExFee") if isinstance(fees, dict) else None
    if fee is None:
        return 0, None
    if not isinstance(fee, dict):
        raise ZeroExError("quote_failed", UNREADABLE)
    try:
        return _amount(fee.get("amount")), cd.address(str(fee.get("token")))
    except cd.Refused:
        raise ZeroExError("quote_failed", UNREADABLE) from None


def parse_quote(body: dict[str, Any]) -> Quote:
    """The fields Osprey uses from a /quote answer; refused when any is missing or odd."""
    tx = body.get("transaction")
    if not isinstance(tx, dict):
        raise ZeroExError("quote_failed", UNREADABLE)
    issues = body.get("issues")
    allowance = issues.get("allowance") if isinstance(issues, dict) else None
    try:
        spender = None if allowance is None else cd.address(str(allowance.get("spender")))
        sell_token, buy_token = cd.address(str(body.get("sellToken"))), cd.address(str(body.get("buyToken")))
        signed = cd.Tx(cd.address(str(tx.get("to"))), cd.from_hex(tx.get("data")), _amount(tx.get("value")))
    except (cd.Refused, AttributeError):
        raise ZeroExError("quote_failed", UNREADABLE) from None
    fee_amount, fee_token = _fee(body)
    return Quote(sell_token, buy_token, _amount(body.get("sellAmount")), _amount(body.get("buyAmount")), signed,
                 spender, fee_amount, fee_token)


def validate(quote: Quote, want: Want, settlers: tuple[str, ...]) -> Checked:
    """Every check before Osprey's key signs a quote. Raises calldata.Refused with the reason; nothing is signed."""
    if not cd.same(quote.sell_token, want.sell.address) or not cd.same(quote.buy_token, want.buy.address):
        raise cd.Refused("wrong_token", "0x quoted different coins than asked.")
    if quote.sell_amount != want.sell_amount:
        raise cd.Refused("wrong_amount", "0x quoted a different amount than asked.")
    if quote.spender is not None and not cd.same(quote.spender, cd.ALLOWANCE_HOLDER):
        raise cd.Refused("foreign_spender", "0x asked for an approval to a contract other than AllowanceHolder.")
    call = cd.check_swap(quote.tx, sell_token=want.sell.address, sell_amount=want.sell_amount,
                         buy_token=want.buy.address, wallet=want.wallet, settlers=settlers)
    prices = cd.check_price(sell_amount=want.sell_amount, sell_decimals=want.sell.decimals, sell_usd=want.sell_usd,
                            buy_amount=quote.buy_amount, min_out=call.min_out, buy_decimals=want.buy.decimals,
                            buy_usd=want.buy_usd, max_gap_pct=get_settings().real_money_crypto_max_gap_pct,
                            slippage_bps=want.slippage(),
                            favourable_pct=None if want.sell.coin == CASH else cd.FAVOURABLE_GAP_PCT)
    return Checked(quote.tx, call.settler, want.sell_amount, quote.buy_amount, call.min_out, prices.gap_pct,
                   prices.worst_pct, quote.fee_amount, quote.fee_token)
