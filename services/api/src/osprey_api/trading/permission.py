"""The pretend auto-trading permission (stands in for Privy's signer and policy): grant, view, expiry, reminder.

Swaps only, the coins of the user's level and of the strategies they subscribe to (set at grant; a grant may name
the strategy being subscribed to), optional
per-trade and per-day caps (none by default), 90 days. Revoke is controls.revoke_permission.
"""

from datetime import datetime, timedelta
from typing import Any

from osprey_strategies import by_slug
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import accounts, ledger, risklevels, scheduler
from ..errors import bad_request
from ..models import Permission, Subscription, User, iso
from ..money import MIN_ORDER_CENTS, usd
from .execute import traded_today_cents

DAYS = 90
REMIND_DAYS = 7


def _m(cents: int) -> str:
    return f"${cents / 100:,.2f}"


def grant_coins(session: Session, user: User, now: datetime, strategy: str | None = None) -> list[str]:
    """What a grant covers: the user's level's coins, then those of their strategies (one above the level too) and
    of `strategy`, the one they are subscribing to right now."""
    coins = list(risklevels.level_coins(user.risk_level))
    acc = accounts.current_account(session, user.key, now)
    slugs = list(session.scalars(select(Subscription.strategy).where(Subscription.account_id == acc.id,
                                                                     Subscription.status != "stopped")))
    for slug in [*slugs, *([strategy] if strategy else [])]:
        coins += [c for c in by_slug(slug).spec.coins if c not in coins]
    return coins


def permission_json(session: Session, user: User, now: datetime) -> dict[str, Any]:
    """The API's Permission. When none is active, coins and caps show what a grant would give (no caps). A cap of
    None is no cap."""
    p = session.get(Permission, user.key)
    status = "none" if p is None else p.status
    if p is not None and status == "active" and (p.expires_at is None or p.expires_at <= now):
        status = "expired"
    active = p is not None and status == "active"
    return {"status": status,
            "allowedCoins": p.allowed_coins if p and active else grant_coins(session, user, now),
            "maxPerTradeUsd": usd(p.max_per_trade_cents) if p and active else None,
            "maxPerDayUsd": usd(p.max_per_day_cents) if p and active else None,
            "grantedAt": iso(p.granted_at) if p else None, "expiresAt": iso(p.expires_at) if p else None,
            "usedTodayUsd": usd(traded_today_cents(session, user.key, now, mode="auto"))}


def _cap(asked: int | None, limit: int | None) -> int | None:
    """A cap asked for, never above the user's own limit. None asked stays no cap: the user's own limits are checked
    on every trade anyway, so a cap copied from them would outlive a limit they later raise or remove."""
    return asked if asked is None or limit is None else min(asked, limit)


def _caps_text(trade: int | None, day: int | None) -> str:
    """The caps in plain words: "up to $50.00 a trade and $120.00 a day", or "no cap on the amount"."""
    parts = [f"{_m(trade)} a trade" if trade is not None else "", f"{_m(day)} a day" if day is not None else ""]
    shown = " and ".join(p for p in parts if p)
    return f"up to {shown}" if shown else "no cap on the amount"


def grant(session: Session, user: User, now: datetime, max_per_trade_cents: int | None = None,
          max_per_day_cents: int | None = None, strategy: str | None = None) -> Permission:
    """Turns the permission on for 90 days. A cap left out (None) is no cap, even when the user set limits (trades
    stop at the limits anyway). A cap is never above the user's own limit. `strategy`: also cover the coins of the
    strategy being subscribed to now. Does not commit."""
    if strategy is not None:
        try:
            by_slug(strategy)
        except KeyError:
            raise bad_request("unknown_strategy", "We don't have that strategy.") from None
    trade = _cap(max_per_trade_cents, user.max_per_trade_cents)
    day = _cap(max_per_day_cents, user.max_per_day_cents)
    if (trade is not None and trade < MIN_ORDER_CENTS) or (trade is not None and day is not None and day < trade):
        raise bad_request("bad_cap", "The most per trade must be at least $1 and no more than the most per day.")
    p = session.get(Permission, user.key)
    if p is None:
        p = Permission(user_key=user.key)
        session.add(p)
    coins = grant_coins(session, user, now, strategy)
    p.status, p.allowed_coins, p.max_per_trade_cents, p.max_per_day_cents = "active", coins, trade, day
    p.granted_at, p.expires_at, p.revoked_at, p.reminded_at = now, now + timedelta(days=DAYS), None, None
    ledger.add_entry(session, user_key=user.key, kind="permission_granted", now=now,
                     title="Auto-trading permission turned on",
                     detail=f"Swaps only, in {', '.join(coins)}; {_caps_text(trade, day)}. "
                            f"Money can never leave your wallet. Ends on {p.expires_at.day} {p.expires_at:%b %Y}. "
                            "Pretend version.")
    return p


def check_expiry(session: Session, now: datetime) -> None:
    """Job: ends permissions past their date, and reminds 7 days before."""
    for p in list(session.scalars(select(Permission).where(Permission.status == "active"))):
        if p.expires_at is None or p.expires_at <= now:
            p.status = "expired"
            ledger.add_entry(session, user_key=p.user_key, kind="permission_expired", now=now,
                             title="Auto-trading permission ended",
                             detail="It lasts 90 days. Auto-trade is blocked until you turn it on again.")
            ledger.add_inbox(session, user_key=p.user_key, kind="permission_expired", now=now,
                             title="Your auto-trading permission ended",
                             body="Auto-trade can't trade until you turn it on again in Account.")
        elif p.reminded_at is None and p.expires_at - timedelta(days=REMIND_DAYS) <= now:
            p.reminded_at = now
            days = max(1, (p.expires_at - now).days)
            ledger.add_inbox(session, user_key=p.user_key, kind="permission_expiring", now=now,
                             title=f"Your auto-trading permission ends in {days} day{'s' if days > 1 else ''}",
                             body=f"It ends on {p.expires_at:%Y-%m-%d}. Turn it on again in Account to keep "
                                  "Auto-trade running.", dedupe_key=f"perm-remind:{p.user_key}:{iso(p.granted_at)}")


scheduler.register("permission_expiry", 30, check_expiry)
