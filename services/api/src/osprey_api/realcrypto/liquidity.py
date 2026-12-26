"""The coins' check, run on the box before a coin trades with real money. deploy/devbox/privy-policy.sh runs it and
saves its result; by hand:

    cd /opt/osprey/src && sudo docker compose exec api python -m osprey_api.realcrypto.liquidity

For each real coin (every coin in packages/shared/real-coins.json but the cash; with `now`, only the coins traded now)
it first reads the token's contract on Base: a coin whose decimals() or symbol() differ from the list is refused. Then
it compares the coin's price at CoW Protocol, where swaps are made, with Coinbase's: a coin passes within 1%. One
further off, or with no price, has too few people trading it on Base. Nothing is signed, and it costs nothing.

The last line is the setting for /opt/osprey/.env: REAL_MONEY_CRYPTO_COINS= and the coins that passed, in the list's
order. When none passes there is no line: an empty setting would mean BTC and ETH. Exit code 0 when every coin passes,
1 when one doesn't, 2 when BASE_MAINNET_RPC_URL isn't set.
"""

import sys
from collections.abc import Callable, Sequence
from decimal import Decimal

from ..config import from_env, set_settings
from ..prices import CoinbaseFeed
from .chain import Chain, ChainError
from .coins import CASH, REAL_COINS, RealCoin, is_tradable
from .cow import Cow, CowError, gap_pct

MAX_GAP_PCT = Decimal(1)


def passing(cow: Cow, coinbase: Callable[[str], Decimal], chain: Chain, say: Callable[[str], None] = print,
            coins: Sequence[RealCoin] | None = None) -> list[str]:
    """Prints one line per coin; returns the coins that passed, in the list's order. `coinbase`: a coin's price there.
    `coins`: the coins checked (every real coin but the cash)."""
    todo = [c for c in (REAL_COINS if coins is None else coins) if c.coin != CASH]
    try:
        bad = chain.coin_problems(todo)
        prices = cow.prices(c for c in todo if c.coin not in bad)
    except (ChainError, CowError) as e:  # Base or CoW didn't answer: no coin can be checked
        say(f"FAIL {e.message}")
        return []
    out = []
    for coin in todo:
        label = f"{coin.coin} ({coin.token})"
        if coin.coin in bad:
            say(f"FAIL {label}: {bad[coin.coin]} Osprey won't trade it.")
            continue
        try:
            gap = gap_pct(prices, coin.coin, Decimal(coinbase(coin.coin)))
        except Exception:  # any failure of the price feed: no price
            say(f"FAIL {label}: no Coinbase price")
            continue
        good = gap is not None and abs(gap) <= MAX_GAP_PCT
        say(f"{'OK  ' if good else 'FAIL'} {label}: " +
            (f"{gap:+.2f}% from Coinbase" if gap is not None else "nobody trades it at CoW Protocol"))
        if good:
            out.append(coin.coin)
    return out


def setting(coins: Sequence[str]) -> str:
    """The .env line for the coins that passed."""
    return "REAL_MONEY_CRYPTO_COINS=" + ",".join(coins)


def check(cow: Cow, coinbase: Callable[[str], Decimal], chain: Chain, say: Callable[[str], None] = print,
          coins: Sequence[RealCoin] | None = None) -> bool:
    """The whole check: the lines, then the setting to copy. True when every coin checked passed."""
    todo = [c for c in (REAL_COINS if coins is None else coins) if c.coin != CASH]
    good = passing(cow, coinbase, chain, say, todo)
    if not good:
        say("No coin passed: keep real money for crypto off.")
        return False
    say(f"{len(good)} of {len(todo)} coins passed. Only these can be bought (privy-policy.sh saves the line below):")
    say(setting(good))
    return len(good) == len(todo)


def main(argv: list[str] | None = None) -> int:
    s = from_env()
    if not s.base_mainnet_rpc_url:
        print("BASE_MAINNET_RPC_URL is not set in /opt/osprey/.env.")
        return 2
    set_settings(s)
    coins = [c for c in REAL_COINS if is_tradable(c.coin)] if argv == ["now"] else None
    return 0 if check(Cow(), CoinbaseFeed().quoter(), Chain(s.base_mainnet_rpc_url), coins=coins) else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
