"""The coins' liquidity check, run by the owner on the box before a coin trades with real money:

    cd /opt/osprey/src && sudo docker compose exec api python -m osprey_api.realcrypto.liquidity

For each real coin it asks 0x for a price (the /price endpoint: no transaction, nothing signed, no wallet needed)
to buy with $100 and $500 of USDC and to sell the same worth of the coin, and compares each with Coinbase's price.
A line passes when 0x's price is within 0.5% of Coinbase's. It also shows any 0x fee: if there is one, the owner
decides before going live. Exit code 0 when every line passes, 1 when one doesn't, 2 when ZEROX_API_KEY isn't set.
"""

import sys
from collections.abc import Callable
from decimal import Decimal

from ..config import from_env
from ..prices import CoinbaseFeed
from . import calldata as cd
from .coins import CASH, REAL_COINS, by_coin
from .zeroex import ZeroEx, ZeroExError

SIZES_USD = (100, 500)
MAX_GAP_PCT = Decimal("0.5")


def check(zx: ZeroEx, coinbase: Callable[[str], Decimal], say: Callable[[str], None] = print) -> bool:
    """Prints one line per coin, side and size; True when they all pass. `coinbase`: a coin's price there."""
    cash = by_coin(CASH)
    assert cash is not None
    ok = True
    for coin in (c for c in REAL_COINS if c.coin != CASH):
        try:
            price = Decimal(coinbase(coin.coin))
        except Exception:
            say(f"FAIL {coin.coin}: no Coinbase price")
            ok = False
            continue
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


def main(argv: list[str] | None = None) -> int:
    key = from_env().zerox_api_key
    if not key:
        print("ZEROX_API_KEY isn't set in /opt/osprey/.env.")
        return 2
    return 0 if check(ZeroEx(key), CoinbaseFeed().quoter()) else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
