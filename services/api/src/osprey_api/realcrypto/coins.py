"""The real coins on Base mainnet (chain 8453), read from packages/shared/real-coins.json: each checked first-hand on
2026-12-16 against the sources the file lists (the research is coins-research/verified.json).

USDC is the cash; every other coin is held as its token on Base (BTC as cbBTC, ETH as WETH, XRP as cbXRP...), so
every swap is token for token and no transaction carries ETH. Osprey's name for a coin is Coinbase's symbol (the price
feed's).

Which coins trade: REAL_MONEY_CRYPTO_COINS (e.g. "BTC,ETH,AERO"), the line the liquidity check prints for the coins
that passed it. Unset, only BTC and ETH trade, never the whole list. A name not listed here is ignored. Decimals marked
unconfirmed come from research alone; for every coin the chain check reads decimals() and symbol() before it is used,
and a coin whose contract says otherwise is refused (check.chain_reasons, liquidity).
"""

import json
from collections.abc import Iterable, Mapping
from dataclasses import dataclass

from ..config import get_settings
from ..risklevels import SHARED

FILE = SHARED / "real-coins.json"
_DATA = json.loads(FILE.read_text())
CHAIN_ID: int = _DATA["chainId"]
CASH: str = _DATA["cash"]
DEFAULT = ("BTC", "ETH")  # traded when REAL_MONEY_CRYPTO_COINS is unset


@dataclass(frozen=True)
class RealCoin:
    coin: str  # Osprey's name for it (Coinbase's symbol, the price feed's)
    token: str  # the token on Base (its symbol() on chain)
    address: str
    decimals: int
    decimals_confirmed: bool  # False: no source showed the decimals; the chain check decides
    sources: tuple[str, ...]
    verified_at: str


REAL_COINS = tuple(RealCoin(c["coin"], c["token"], c["address"], c["decimals"], c["decimalsConfirmed"],
                            tuple(c["sources"]), c["verifiedAt"]) for c in _DATA["coins"])
_BY_COIN = {c.coin: c for c in REAL_COINS}


def by_coin(coin: str) -> RealCoin | None:
    return _BY_COIN.get(coin)


def tradable() -> tuple[str, ...]:
    """The coins real money buys and sells (not the cash): those REAL_MONEY_CRYPTO_COINS lists, or BTC and ETH when it
    is unset. In the list's order."""
    wanted = {c.strip().upper() for c in get_settings().real_money_crypto_coins.split(",") if c.strip()}
    wanted = wanted or set(DEFAULT)
    return tuple(c.coin for c in REAL_COINS if c.coin != CASH and c.coin in wanted)


def is_tradable(coin: str) -> bool:
    return coin in tradable()


def sellable() -> tuple[str, ...]:
    """Every coin on the list but the cash: one no longer traded can't be bought, but whoever holds it can sell it."""
    return tuple(c.coin for c in REAL_COINS if c.coin != CASH)


def watched(balances: Mapping[str, str] | None = None, booked: Iterable[str] = ()) -> list[RealCoin]:
    """The coins the wallet is read for: the cash, the coins traded, any coin the last read found in it, and any coin
    Osprey's books hold (`booked`), so a coin taken out of REAL_MONEY_CRYPTO_COINS while held is still reconciled, even
    one bought and taken out before the next read. Not all 36: that would be 72 chain reads every 5 minutes."""
    held = {c for c, units in (balances or {}).items() if units not in ("0", "")}
    keep = {CASH, *tradable(), *held, *booked}
    return [c for c in REAL_COINS if c.coin in keep]


def json_list() -> list[dict[str, str]]:
    """The coins traded and the cash, for GET /real-money."""
    return [{"coin": c.coin, "token": c.token, "address": c.address} for c in REAL_COINS
            if c.coin == CASH or c.coin in tradable()]
