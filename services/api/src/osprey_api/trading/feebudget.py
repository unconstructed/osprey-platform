"""Fee budget (fee guards, step B; owner, 2026-12-06): it slows a strategy, never stops it.

Once a strategy's fees in the last 30 days reach its budget (1% of its money, unless the customer picks another), it
buys at most once a week until they are back under it; buys made at the same moment (one decision) count as one.
Sells always go through. A buy that waits is owed (trading/catchup.py): the retry job makes it, in one trade to the
strategy's latest target at that day's price, as soon as the budget allows; raising the budget makes it at once.
"""

from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..errors import bad_request
from ..models import FeeBudget, Fill, Subscription

DEFAULT_PCT = 1.0
RANGE = (0.1, 10.0)  # percent, one decimal
WINDOW = timedelta(days=30)
WAIT = timedelta(days=7)


@dataclass(frozen=True)
class Budget:
    pct: float
    budget_cents: int
    fees_cents: int  # paid in the last 30 days
    last_buy_at: datetime | None

    @property
    def used_up(self) -> bool:
        return self.fees_cents > 0 and self.fees_cents >= self.budget_cents

    def next_buy_at(self, now: datetime) -> datetime | None:
        """While used up: when the week since its last buy ends (None: it may buy now)."""
        if not self.used_up or self.last_buy_at is None or now >= self.last_buy_at + WAIT:
            return None
        return self.last_buy_at + WAIT

    def blocks(self, now: datetime) -> bool:
        """A buy now waits: used up and it bought within the week, but not at this same moment."""
        return self.next_buy_at(now) is not None and self.last_buy_at != now


def fees_cents(session: Session, pool_id: str, now: datetime) -> int:
    """Fees the pool paid in the last 30 days, shown beside the strategy's gain."""
    return int(session.scalar(select(func.coalesce(func.sum(Fill.fee_cents), 0))
                              .where(Fill.pool_id == pool_id, Fill.at >= now - WINDOW)) or 0)


def pct_of(session: Session, sub_id: str) -> float:
    row = session.get(FeeBudget, sub_id)
    return row.pct if row is not None else DEFAULT_PCT


def checked(pct: float) -> float:
    """The typed budget, to one decimal, or a 400."""
    low, high = RANGE
    if not low <= pct <= high:  # NaN fails too
        raise bad_request("bad_fee_budget", f"The fee budget must be from {low:g} to {high:g} percent.")
    return round(float(pct), 1)


def set_pct(session: Session, sub_id: str, pct: float) -> None:
    """Stores a checked budget. Does not commit."""
    row = session.get(FeeBudget, sub_id)
    if row is None:
        session.add(FeeBudget(subscription_id=sub_id, pct=pct))
    else:
        row.pct = pct


def status(session: Session, sub: Subscription, pool_id: str | None, value_cents: int | None,
           now: datetime) -> Budget:
    """The budget is `pct` of the sleeve's value (what was put in while a price is missing)."""
    pct = pct_of(session, sub.id)
    base = value_cents if value_cents is not None else sub.allocation_cents
    if pool_id is None:
        return Budget(pct, int(base * pct / 100), 0, None)
    last = session.scalar(select(func.max(Fill.at)).where(Fill.pool_id == pool_id, Fill.side == "buy"))
    return Budget(pct, int(base * pct / 100), fees_cents(session, pool_id, now), last)


def day(t: datetime) -> str:
    """"13 Dec" (UTC)."""
    return f"{t.day} {t:%b}"
