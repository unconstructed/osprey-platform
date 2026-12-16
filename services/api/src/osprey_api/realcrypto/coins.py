"""The real coins on Base mainnet (chain 8453): the Python copy of packages/shared/real-coins.json (test_real_gate keeps
them the same). Checked first-hand on 2026-12-16 from Optimism's Superchain token list and Coinbase's AgentKit.

USDC is the cash; BTC is held as cbBTC and ETH as WETH, so every swap is token for token and no transaction carries
ETH. Nothing else trades on real money for now. REAL_MONEY_CRYPTO_COINS (e.g. "BTC") can only narrow the coins traded;
a name not listed here is ignored. cbBTC's decimals come from research: the chain check reads decimals() and symbol()
before a coin is used.
"""

from dataclasses import dataclass

from ..config import get_settings

CHAIN_ID = 8453
CASH = "USDC"


@dataclass(frozen=True)
class RealCoin:
    coin: str  # Osprey's name for it (the price feed's)
    token: str  # the token on Base
    address: str
    decimals: int
    source: str
    verified_at: str


_LIST = ("https://raw.githubusercontent.com/ethereum-optimism/ethereum-optimism.github.io/master/"
         "optimism.tokenlist.json")
_AGENTKIT = ("https://raw.githubusercontent.com/coinbase/agentkit/main/python/coinbase-agentkit/coinbase_agentkit/"
             "action_providers/erc20/constants.py")

REAL_COINS = (
    RealCoin("USDC", "USDC", "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", 6, f"{_LIST} and {_AGENTKIT}", "2026-12-16"),
    RealCoin("ETH", "WETH", "0x4200000000000000000000000000000000000006", 18, f"{_LIST} and {_AGENTKIT}", "2026-12-16"),
    RealCoin("BTC", "cbBTC", "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf", 8, _AGENTKIT, "2026-12-16"),
)
_BY_COIN = {c.coin: c for c in REAL_COINS}


def by_coin(coin: str) -> RealCoin | None:
    return _BY_COIN.get(coin)


def tradable() -> tuple[str, ...]:
    """The coins real money buys and sells (not the cash), narrowed by REAL_MONEY_CRYPTO_COINS when it is set."""
    wanted = {c.strip().upper() for c in get_settings().real_money_crypto_coins.split(",") if c.strip()}
    return tuple(c.coin for c in REAL_COINS if c.coin != CASH and (not wanted or c.coin in wanted))


def is_tradable(coin: str) -> bool:
    return coin in tradable()


def json_list() -> list[dict[str, str]]:
    """The coins traded and the cash, for GET /real-money."""
    return [{"coin": c.coin, "token": c.token, "address": c.address} for c in REAL_COINS
            if c.coin == CASH or c.coin in tradable()]
