"""Fills a trade against one pool at a price (no checks; the router checks first)."""

from datetime import datetime, time
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import accounts, stocks
from ..models import Fill
from ..money import FillError, compute_fill
from .intent import TradeIntent


def execute_fill(session: Session, intent: TradeIntent, price: Decimal, now: datetime, user_key: str,
                 approval_id: str | None = None) -> Fill:
    """Moves cash and coins in the pool and records the fill. Raises FillError (nothing changed). Never on the real
    book: its trades are swaps on Base, booked from the receipt (realcrypto/)."""
    if accounts.is_real(user_key):
        raise FillError("not_on_real_money", "This trade can't be made with real money here, so nothing was traded.")
    pool = accounts.get_pool(session, intent.account_id, intent.pool)
    if pool is None:
        raise FillError("no_pool", "This money pot is closed.")
    held = accounts.holdings(session, pool.id).get(intent.coin, 0)
    m = compute_fill(intent.coin, intent.side, intent.usd_cents, price, pool.cash_cents, held)
    pool.cash_cents = m.cash_after_cents
    accounts.set_holding(session, pool.id, intent.coin, m.held_after_e12)
    fill = Fill(user_key=user_key, account_id=intent.account_id, pool_id=pool.id, pool_key=pool.key, at=now,
                coin=intent.coin, side=intent.side, qty_e12=m.qty_e12, price=price, usd_cents=m.gross_cents,
                fee_cents=m.fee_cents, source=intent.source, source_id=intent.source_id, mode=intent.mode,
                signal_id=intent.signal_id, subscription_id=intent.subscription_id, rule_id=intent.rule_id,
                approval_id=approval_id, why=intent.why)
    session.add(fill)
    session.flush()
    return fill


def traded_today_cents(session: Session, user_key: str, now: datetime, mode: str | None = None) -> int:
    """Gross USD traded today (UTC) by the user, all sources, stock orders too; `mode="auto"` for Auto-trade fills
    only (stock orders are all by hand)."""
    q = select(func.coalesce(func.sum(Fill.usd_cents), 0)).where(
        Fill.user_key == user_key, Fill.at >= datetime.combine(now.date(), time(0), now.tzinfo))
    if mode is not None:
        q = q.where(Fill.mode == mode)
        return int(session.scalar(q) or 0)
    return int(session.scalar(q) or 0) + stocks.traded_today_cents(session, user_key, now)
