"""The coins' liquidity check, run by the owner on the box before a coin trades with real money:

    cd /opt/osprey/src && sudo docker compose exec api python -m osprey_api.realcrypto.liquidity

For each real coin (every coin in packages/shared/real-coins.json but the cash) it first reads the token's contract on
Base: a coin whose decimals() or symbol() differ from the list is refused, with nothing asked of 0x. Then it asks 0x
for a price (the /price endpoint: no transaction, nothing signed, no wallet needed) to buy with $100 and $500 of USDC
and to sell the same worth of the coin, and compares each with Coinbase's price. A line passes when 0x's price is
within 0.5% of Coinbase's; a coin passes when its contract checks out, Osprey's Privy policy can carry its price
(policy.representable: limits that don't round to nothing), and all four of its lines pass. It also shows any
0x fee: if there is one, the owner decides before going live.

The last line is the setting to copy into /opt/osprey/.env: REAL_MONEY_CRYPTO_COINS= and the coins that passed, in
the list's order. When none passes there is no line: an empty setting would mean BTC and ETH. Exit code 0 when
every coin passes, 1 when one doesn't, 2 when ZEROX_API_KEY or BASE_MAINNET_RPC_URL isn't set.
"""

import sys
from collections.abc import Callable, Sequence
from decimal import Decimal

from ..config import from_env
from ..prices import CoinbaseFeed
from . import calldata as cd
from . import policy
from .chain import Chain, ChainError
from .coins import CASH, REAL_COINS, RealCoin, by_coin
from .zeroex import ZeroEx, ZeroExError

SIZES_USD = (100, 500)
MAX_GAP_PCT = Decimal("0.5")


def _coin_lines(zx: ZeroEx, coin: RealCoin, price: Decimal, say: Callable[[str], None]) -> bool:
    cash = by_coin(CASH)
    assert cash is not None
    ok = True
    for usd in SIZES_USD:
        usdc = usd * 10**cash.decimals
        qty = int(Decimal(usd) / price * 10**coin.decimals)
        for side, sell, buy, amount, sell_usd, buy_usd in (
                ("buy", cash, coin, usdc, Decimal(1), price), ("sell", coin, cash, qty, price, Decimal(1))):
            label = f"{coin.coin} ({coin.token}) {side} ${usd}"
            try:
                p = zx.price(sell, buy, amount)
                gap = cd.gap_pct(amount, sell.decimals, sell_usd, p.buy_amount, buy.decimals, buy_usd)
            except (ZeroExError, cd.Refused) as e:
                say(f"FAIL {label}: {e.message}")
                ok = False
                continue
            fee = "no 0x fee" if not p.fee_amount else f"0x fee {p.fee_amount} of {p.fee_token}"
            good = abs(gap) <= MAX_GAP_PCT
            ok = ok and good
            say(f"{'OK  ' if good else 'FAIL'} {label}: {gap:.2f}% from Coinbase, {fee}")
    return ok


def passing(zx: ZeroEx, coinbase: Callable[[str], Decimal], chain: Chain, say: Callable[[str], None] = print,
            coins: Sequence[RealCoin] | None = None) -> list[str]:
    """Prints one line per coin, side and size; returns the coins that passed, in the list's order. `coinbase`: a
    coin's price there. `coins`: the coins checked (every real coin but the cash)."""
    todo = [c for c in (REAL_COINS if coins is None else coins) if c.coin != CASH]
    try:
        bad = chain.coin_problems(todo)
    except ChainError as e:  # Base didn't answer: no coin can be checked
        say(f"FAIL Base mainnet: {e.message}")
        return []
    out = []
    for coin in todo:
        if coin.coin in bad:
            say(f"FAIL {coin.coin} ({coin.token}): {bad[coin.coin]} Osprey won't trade it.")
            continue
        try:
            price = Decimal(coinbase(coin.coin))
        except Exception:  # any failure of the price feed: no price
            say(f"FAIL {coin.coin}: no Coinbase price")
            continue
        why = policy.representable(coin.coin, price)
        if why is not None:  # its price is too small for the policy's limits: it can't be on the line
            say(f"FAIL {coin.coin} ({coin.token}): {why} Osprey won't trade it.")
            continue
        if _coin_lines(zx, coin, price, say):
            out.append(coin.coin)
    return out


def setting(coins: Sequence[str]) -> str:
    """The .env line for the coins that passed."""
    return "REAL_MONEY_CRYPTO_COINS=" + ",".join(coins)


def check(zx: ZeroEx, coinbase: Callable[[str], Decimal], chain: Chain, say: Callable[[str], None] = print,
          coins: Sequence[RealCoin] | None = None) -> bool:
    """The whole check: the lines, then the setting to copy. True when every coin checked passed."""
    todo = [c for c in (REAL_COINS if coins is None else coins) if c.coin != CASH]
    good = passing(zx, coinbase, chain, say, todo)
    if not good:
        say("No coin passed: keep real money for crypto off.")
        return False
    say(f"{len(good)} of {len(todo)} coins passed. Copy this line into /opt/osprey/.env (only these trade), then make "
        "a new Privy policy (privy-policy.sh) and turn crypto off and on:")
    say(setting(good))
    return len(good) == len(todo)


def main(argv: list[str] | None = None) -> int:
    s = from_env()
    missing = [n for n, v in (("ZEROX_API_KEY", s.zerox_api_key), ("BASE_MAINNET_RPC_URL", s.base_mainnet_rpc_url))
               if not v]
    if missing:
        print(f"{' and '.join(missing)} {'is' if len(missing) == 1 else 'are'} not set in /opt/osprey/.env.")
        return 2
    return 0 if check(ZeroEx(s.zerox_api_key), CoinbaseFeed().quoter(), Chain(s.base_mainnet_rpc_url)) else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
