"""Money as integers: USD in cents, coin quantities in units of 1e-12 (qty_e12).

The fill math mirrors apps/mobile/src/lib/paper.ts (spec section 3): fee 0.3% of the gross (placeholder for Base
swap costs) rounded half-up to the cent; minimum order 1 USD; a buy spends `usd` and receives (usd - fee) / price
coins, rounded down to 1e-12; a sell of `usd` sells usd / price coins, or everything when less than 1 cent would be
left, and receives gross - fee.
"""

from collections.abc import Mapping
from dataclasses import dataclass
from decimal import ROUND_DOWN, ROUND_HALF_UP, Decimal

FEE_RATE = Decimal("0.003")  # placeholder for Base swap fees and slippage
MIN_ORDER_CENTS = 100
START_CENTS = 1_000_000  # 10,000 USD of pretend money
MAX_AMOUNT_USD = 10_000_000  # the most any one amount can be: only catches typos, never a limit (owner, 2026-11-30)
MAX_AMOUNT_CENTS = MAX_AMOUNT_USD * 100
QTY_SCALE = 10**12
DUST = Decimal("0.01")  # less than a cent of a coin counts as none


def to_cents(usd: Decimal | float | int | str) -> int:
    """Dollars to cents, half-up."""
    return int((Decimal(str(usd)) * 100).quantize(Decimal(1), ROUND_HALF_UP))


def usd(cents: int | None) -> float | None:
    """Cents to a JSON number of dollars (2 decimals)."""
    return None if cents is None else round(cents / 100, 2)


def qty(qty_e12: int) -> float:
    return qty_e12 / QTY_SCALE


def qty_dec(qty_e12: int) -> Decimal:
    return Decimal(qty_e12) / QTY_SCALE


def fee_cents(gross_cents: int) -> int:
    return int((Decimal(gross_cents) * FEE_RATE).quantize(Decimal(1), ROUND_HALF_UP))


def value_cents_of(qty_e12: int, price: Decimal) -> Decimal:
    """Exact value in cents (not rounded)."""
    return qty_dec(qty_e12) * price * 100


class FillError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code, self.message = code, message


@dataclass(frozen=True)
class FillMath:
    side: str
    qty_e12: int  # coins bought or sold
    gross_cents: int  # dollars paid (buy) or the coins' value (sell), before the fee
    fee_cents: int
    cash_after_cents: int
    held_after_e12: int  # 0 when less than a cent of the coin is left


def compute_fill(coin: str, side: str, usd_cents: int, price: Decimal, cash_cents: int, held_e12: int) -> FillMath:
    """Fills a market order for `usd_cents` of `coin` at `price`, taking the fee from the cash side."""
    if not price.is_finite() or price <= 0:
        raise FillError("no_price", f"No live price for {coin} yet.")
    if usd_cents < MIN_ORDER_CENTS:
        raise FillError("too_small", "The smallest order is $1.")
    if side == "buy":
        if usd_cents > cash_cents:
            raise FillError("not_enough_cash", "Not enough cash.")
        gross = usd_cents
        fee = fee_cents(gross)
        q = int((Decimal(gross - fee) / 100 / price * QTY_SCALE).to_integral_value(ROUND_DOWN))
        cash = cash_cents - gross
        left = held_e12 + q
    else:
        held_value = value_cents_of(held_e12, price)  # exact cents
        held_cents = int(held_value.quantize(Decimal(1), ROUND_HALF_UP))
        if usd_cents > held_cents:
            raise FillError("not_enough_coin", f"You hold ${held_cents / 100:,.2f} of {coin}.")
        sell_all = (held_value - usd_cents) / 100 < DUST  # selling (almost) everything sells it all
        q = held_e12 if sell_all else int((Decimal(usd_cents) / 100 / price * QTY_SCALE).to_integral_value(ROUND_DOWN))
        gross = held_cents if sell_all else usd_cents
        fee = fee_cents(gross)
        cash = cash_cents + gross - fee
        left = held_e12 - q
    if value_cents_of(left, price) / 100 < DUST:
        left = 0
    return FillMath(side, q, gross, fee, cash, left)


def value_cents(cash_cents: int, qty_e12: Mapping[str, int], prices: Mapping[str, Decimal]) -> int | None:
    """Cash plus every coin at its price, in cents; None while a held coin has no price yet."""
    total = Decimal(cash_cents)
    for coin, q in qty_e12.items():
        if not q:
            continue
        p = prices.get(coin)
        if p is None:
            return None
        total += value_cents_of(q, p)
    return int(total.quantize(Decimal(1), ROUND_HALF_UP))


def holdings_of(cash_cents: int, qty_e12: Mapping[str, int], prices: Mapping[str, Decimal]) -> list[dict[str, object]]:
    """What is held, in dollars, biggest first, cash as USDC. Coins without a price yet are left out."""
    out: list[tuple[str, Decimal]] = []
    if cash_cents >= 1:
        out.append(("USDC", Decimal(cash_cents) / 100))
    for coin, q in qty_e12.items():
        p = prices.get(coin)
        if p is not None and q and qty_dec(q) * p >= Decimal("0.005"):
            out.append((coin, qty_dec(q) * p))
    out.sort(key=lambda h: h[1], reverse=True)
    return [{"coin": c, "valueUsd": round(float(v), 2)} for c, v in out]


def moved_peak(peak: int | None, before: int | None, after: int | None) -> int | None:
    """A peak after money moved in or out: as far above the new value, in percent, as it was above the old one."""
    if not peak or not before or after is None:
        return after
    return max(round(peak * after / before), after)
