"""Real swaps (real_swaps) in flight: what they commit. The books move only when a swap's receipt is booked
(realcrypto/book.py), so a swap accepted but not booked yet is counted here instead: its buy's cash, its sell's coins,
the cash its sell should bring, and its value toward the caps. Kept light (accounts.py imports it).
"""

import math
from collections.abc import Mapping
from datetime import datetime
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..models import RealSignLog, RealSwap
from ..money import value_cents_of
from ..prices import get_prices

QUEUED, WORKING = "queued", "working"
ACTIVE = (QUEUED, WORKING)  # accepted, not finished: counted as committed


def worst_case_pct() -> Decimal:
    """How far below the feed's price a sell may fill: the gap allowed to the feed plus the slippage."""
    s = get_settings()
    return Decimal(str(s.real_money_crypto_max_gap_pct)) + Decimal(str(s.real_money_crypto_slippage_bps)) / 100


def active(session: Session, account_id: str, *, pool_key: str | None = None, coin: str | None = None,
           side: str | None = None, exclude: str | None = None) -> list[RealSwap]:
    """An account's swaps accepted and not finished (oldest first), narrowed as asked; `exclude` leaves one out (the
    swap being checked again before it is sent)."""
    q = select(RealSwap).where(RealSwap.account_id == account_id, RealSwap.status.in_(ACTIVE))
    if pool_key is not None:
        q = q.where(RealSwap.pool_key == pool_key)
    if coin is not None:
        q = q.where(RealSwap.coin == coin)
    if side is not None:
        q = q.where(RealSwap.side == side)
    if exclude is not None:
        q = q.where(RealSwap.id != exclude)
    return list(session.scalars(q.order_by(RealSwap.queue_no).execution_options(populate_existing=True)))


def buy_left_cents(swap: RealSwap) -> int:
    return max(swap.usd_cents - swap.spent_cents, 0) if swap.side == "buy" else 0


def sell_left_e12(swap: RealSwap) -> int:
    return max(swap.qty_e12 - swap.done_e12, 0) if swap.side == "sell" else 0


def buy_cents(session: Session, account_id: str, pool_key: str | None = None, exclude: str | None = None) -> int:
    """The cash a pool's (or the account's) buys in flight will still spend."""
    return sum(buy_left_cents(s) for s in active(session, account_id, pool_key=pool_key, side="buy", exclude=exclude))


def sell_qty_e12(session: Session, account_id: str, pool_key: str, coin: str, exclude: str | None = None) -> int:
    """The coins a pool's sells in flight will still sell."""
    return sum(sell_left_e12(s) for s in active(session, account_id, pool_key=pool_key, coin=coin, side="sell",
                                                exclude=exclude))


def active_value_cents(session: Session, account_id: str, prices: Mapping[str, Decimal],
                       exclude: str | None = None) -> int:
    """What the account's swaps in flight will still trade, in dollars (buys as asked, sells at `prices`; rounded
    up): they count toward the day's caps before they are booked."""
    total = Decimal(0)
    for s in active(session, account_id, exclude=exclude):
        if s.side == "buy":
            total += buy_left_cents(s)
        elif (p := prices.get(s.coin)) is not None:
            total += value_cents_of(sell_left_e12(s), p)
        else:
            total += s.usd_cents  # no price: the value when accepted
    return math.ceil(total)


def sell_cash_cents(session: Session, account_id: str, pool_key: str) -> int:
    """The cash a pool's sells in flight should still bring, at the feed's latest price less the worst case
    (rounded down; a coin with no price counts 0). A buy beside them may count on it; the worker checks the cash there
    really is before it sends the buy."""
    prices = get_prices().latest_prices()
    keep = 1 - worst_case_pct() / 100
    total = 0
    for swap in active(session, account_id, pool_key=pool_key, side="sell"):
        price = prices.get(swap.coin)
        left = sell_left_e12(swap)
        if price is not None and left:
            total += math.floor(value_cents_of(left, price) * keep)
    return max(total, 0)


def approved_units(session: Session, user_key: str, token: str, since: datetime) -> int:
    """What Osprey's key asked to approve of `token` (its address as calldata.address writes it) since `since`, every
    attempt counted (Privy's policy sums approvals over 24 hours; a signing that may not have gone counts too)."""
    amounts = session.scalars(select(RealSignLog.amount).where(
        RealSignLog.user_key == user_key, RealSignLog.step == "approve", RealSignLog.outcome == "requested",
        RealSignLog.to == token, RealSignLog.at > since))
    return sum(int(a) for a in amounts if a)


def next_queue_no(session: Session, user_key: str) -> int:
    """The next place in the wallet's queue (call under the account lock)."""
    last = session.scalar(select(RealSwap.queue_no).where(RealSwap.user_key == user_key)
                          .order_by(RealSwap.queue_no.desc()).limit(1))
    return (last or 0) + 1


def toward(session: Session, account_id: str, pool_key: str, coin: str, price: Decimal) -> tuple[Decimal, int]:
    """A pool's swaps on their way, as a strategy sizes its next trade: (the cents they will still move into `coin`,
    at `price`: buys in, sells out; the cash all its buys on their way will still spend). A new decision while one is
    on its way is sized as if it was made, so it never buys or sells the same thing twice."""
    moved = Decimal(0)
    for s in active(session, account_id, pool_key=pool_key, coin=coin):
        moved += buy_left_cents(s) if s.side == "buy" else -value_cents_of(sell_left_e12(s), price)
    return moved, buy_cents(session, account_id, pool_key)
