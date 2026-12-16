"""Signals in (the engine, the API's own custom-settings runs, dev tools): each stored once, then fanned out to the
subscriptions it is for, sizing each sleeve to `targetShare` of its value. Also the engine's model-account status."""

import logging
from dataclasses import dataclass
from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from osprey_strategies import by_slug
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .. import accounts
from ..models import Account, ModelAccount, ModelAccountPoint, SignalReceived, Subscription, iso
from ..money import MIN_ORDER_CENTS, qty_dec, to_cents, usd
from ..prices import get_prices
from ..realcrypto import swaps as real_swaps
from . import approvals, catchup, router  # (approvals imports this module: used at call time only)
from .intent import Side, SubmitResult, TradeIntent

log = logging.getLogger(__name__)
SERIES_DAYS, SERIES_POINTS = 7, 300


@dataclass(frozen=True)
class SignalIn:
    id: str
    strategy: str
    coin: str
    direction: str
    target_share: float
    reason: str
    price_at_decision: Decimal
    created_at: datetime
    expires_at: datetime


def take(session: Session, signals: list[SignalIn], now: datetime, origin: str = "engine",
         user_key: str | None = None) -> tuple[int, int]:
    """Stores each new signal and trades every active default-settings subscription to it (a paused one only
    records its new target, to catch up when it is turned back on), or only `user_key`'s (dev tools). Returns
    (accepted, duplicates). A signal past its expiresAt is stored but not traded. Commits."""
    accepted = duplicates = 0
    for s in signals:
        if session.get(SignalReceived, s.id) is not None:
            duplicates += 1
            continue
        row = SignalReceived(id=s.id, strategy=s.strategy, coin=s.coin, direction=s.direction,
                             target_share=s.target_share, reason=s.reason, price_at_decision=s.price_at_decision,
                             created_at=s.created_at, expires_at=s.expires_at, received_at=now, origin=origin)
        session.add(row)
        try:
            session.commit()
        except IntegrityError:  # the same signal arrived at the same moment
            session.rollback()
            duplicates += 1
            continue
        accepted += 1
        if now >= s.expires_at:
            continue
        q = select(Subscription).join(Account, Account.id == Subscription.account_id).where(
            Subscription.strategy == s.strategy, Subscription.status.in_(("active", "paused")),
            Subscription.custom_settings.is_(False), Account.status == "open").order_by(Subscription.created_at)
        if user_key is not None:
            q = q.where(Subscription.user_key == user_key)
        for sub in list(session.scalars(q)):
            try:
                r = act(session, sub, row, now)
                if r is not None and r.status in ("filled", "pending", "sending") and not r.duplicate:
                    catchup.with_this_buy(session, sub.id, now)  # buys the fee budget held back go with it
            except Exception:  # one subscription failing must not stop the others
                log.exception("signal %s for subscription %s failed", s.id, sub.id)
                session.rollback()
    return accepted, duplicates


def act(session: Session, sub: Subscription, sig: SignalReceived, now: datetime,
        quiet_code: str | None = None) -> SubmitResult | None:
    """Brings the sleeve's coin to the signal's target share and submits the difference (None when under $1, or
    when the subscription is paused or stopped). What became of it is noted for catch-up (catchup.py); a catch-up
    passes the reason it was stopped before as `quiet_code`. Commits."""
    price = get_prices().price(sig.coin, now) or sig.price_at_decision  # a stale price is refused by the router
    retry = quiet_code is not None
    with accounts.account_lock(sub.account_id):
        session.get(Subscription, sub.id, populate_existing=True)  # its status and mode now, not when it was listed
        if sub.status == "stopped":
            session.commit()
            return None
        sub.targets = {**(sub.targets or {}), sig.coin: sig.target_share}
        approvals.replace_older(session, sub.id, sig.coin, now, keep_signal_id=sig.id)
        if sub.status != "active":  # paused: owed until it is turned back on
            catchup.note(session, sub, sig.coin, sig.target_share, sig.reason, "subscription_paused", now, retry)
            session.commit()
            return None
        # Approve each trade: a buy may count on the cash of the sells asked beside it (a swap in a mix all in coins).
        # On the real book, in both modes, also on the cash its sells on their way to Base should bring.
        real = accounts.is_real(sub.user_key)
        waiting = accounts.waiting_cash_cents(session, sub.account_id, sub.id) if sub.mode == "approve" or real else 0
        sized = size_to_target(session, sub.account_id, sub.id, sig.coin, sig.target_share, price, waiting=waiting)
        if sized is None:
            catchup.note(session, sub, sig.coin, sig.target_share, sig.reason, None, now, retry)
            session.commit()
            return None
        side, cents = sized
        spec = by_slug(sub.strategy).spec
        r = router.submit(session, TradeIntent(
            account_id=sub.account_id, pool=sub.id, coin=sig.coin, side=side, usd_cents=cents,
            source="dev" if sig.origin == "dev" else "strategy", source_id=sub.id,
            source_name=spec.name, mode="approve" if sub.mode == "approve" else "auto",
            signal_id=sig.id, price_at_decision=sig.price_at_decision, expires_at=sig.expires_at, why=sig.reason,
            quiet_code=quiet_code), now)
        if not r.duplicate:
            code = None if r.status in ("filled", "pending", "sending") else r.code  # a real swap: noted when it ends
            catchup.note(session, sub, sig.coin, sig.target_share, sig.reason, code, now, retry)
            session.commit()
        return r


def size_to_target(session: Session, account_id: str, pool_key: str, coin: str, target: float,
                   price: Decimal, cash_now: bool = True, waiting: int = 0) -> tuple[Side, int] | None:
    """(side, cents) that bring `coin` to `target` of the pool's value; a target of 0 sells all. None under $1. A buy
    is capped at the pool's cash and the `waiting` cash its sells still waiting for an OK will free, unless
    `cash_now` is False: a plan made before its sells have freed their cash."""
    pool = accounts.get_pool(session, account_id, pool_key)
    if pool is None:
        return None
    held_e12 = accounts.holdings(session, pool.id).get(coin, 0)
    value = accounts.pool_value_cents(session, pool, get_prices().latest_prices() | {coin: price})
    if value is None:
        return None
    held = qty_dec(held_e12) * price * 100
    cash = pool.cash_cents
    acc = session.get(Account, account_id)
    if acc is not None and accounts.is_real(acc.user_key):  # the real book: swaps on their way count as made
        on_way, held_back = real_swaps.toward(session, account_id, pool_key, coin, price)
        held, cash = held + on_way, cash - held_back
    diff = Decimal(str(target)) * value - held
    side: Side
    if target <= 0:
        side, cents = "sell", int(max(held, Decimal(0)).quantize(Decimal(1), ROUND_HALF_UP))
    elif diff > 0:
        side, cents = "buy", min(int(diff), cash + waiting) if cash_now else int(diff)
    else:
        side, cents = "sell", int(-diff)
    return (side, cents) if cents >= MIN_ORDER_CENTS else None


# --- the engine's model accounts ---

def record_model_account(session: Session, slug: str, *, started_at: datetime, start_usd: float, value_usd: float,
                         max_drawdown_pct: float, targets: dict[str, float], at: datetime) -> None:
    """Keeps the latest status and one series point per 5 minutes. Does not commit."""
    ma = session.get(ModelAccount, slug)
    if ma is None:
        ma = ModelAccount(slug=slug)
        session.add(ma)
    ma.started_at, ma.start_cents, ma.value_cents = started_at, to_cents(start_usd), to_cents(value_usd)
    ma.max_drawdown_pct, ma.targets, ma.updated_at = max_drawdown_pct, dict(targets), at
    t = int(at.timestamp()) // 300 * 300
    point = session.scalars(select(ModelAccountPoint).where(ModelAccountPoint.slug == slug,
                                                            ModelAccountPoint.t == t)).first()
    if point is None:
        session.add(ModelAccountPoint(slug=slug, t=t, value_cents=to_cents(value_usd)))
    else:
        point.value_cents = to_cents(value_usd)


def model_account_json(session: Session, slug: str, now: datetime) -> dict[str, Any] | None:
    """The API's ModelAccount, with the last 7 days of value (at most 300 points), or None before the engine
    has reported."""
    ma = session.get(ModelAccount, slug)
    if ma is None:
        return None
    since = int(now.timestamp()) - SERIES_DAYS * 86400
    pts = list(session.scalars(select(ModelAccountPoint).where(
        ModelAccountPoint.slug == slug, ModelAccountPoint.t >= since).order_by(ModelAccountPoint.t)))
    if len(pts) > SERIES_POINTS:
        pts = pts[:: len(pts) // SERIES_POINTS + 1] + [pts[-1]]
    ret = (ma.value_cents - ma.start_cents) / ma.start_cents * 100 if ma.start_cents else 0.0
    return {"startedAt": iso(ma.started_at), "startUsd": usd(ma.start_cents), "valueUsd": usd(ma.value_cents),
            "returnPct": round(ret, 2), "maxDrawdownPct": ma.max_drawdown_pct, "targets": ma.targets,
            "updatedAt": iso(ma.updated_at), "series": [{"t": p.t, "v": usd(p.value_cents)} for p in pts]}
