"""The pretend auto-trading permission (stands in for Privy's signer and policy): grant, view, expiry, reminder.

Swaps only, in every coin we trade (owner, 2026-12-05: there is no customer risk level any more), optional
per-trade and per-day caps (none by default), 90 days. Revoke is controls.revoke_permission.

On the owner's real book (realcrypto/) it is what lets Osprey's key make swaps while the owner is away: the real
coins only, and caps never above Osprey's own (REAL_MONEY_CRYPTO_MAX_TRADE_USD and _MAX_DAY_USD; a cap left out is
that cap). Osprey's key and its Privy policy are what sign; the permission decides when they may for Auto-trade.
"""

from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import accounts, ledger, risklevels, scheduler, venue
from ..config import get_settings
from ..errors import bad_request
from ..models import Permission, User, iso
from ..money import MIN_ORDER_CENTS, usd
from ..prices import get_prices
from ..realcrypto import gate as real_gate
from .execute import traded_today_cents

DAYS = 90
REMIND_DAYS = 7


def _m(cents: int) -> str:
    return f"${cents / 100:,.2f}"


def grant_coins(user_key: str = "") -> list[str]:
    """What a grant covers: every coin we trade (the featured ones first, then every other coin Coinbase lists; it
    stays swaps only, with the caps, and money never leaves); on the real book, the real coins traded."""
    listed = get_prices().coins
    every = ([c for c in risklevels.COINS if c == risklevels.CASH or c in listed]
             + [c for c in listed if c not in risklevels.COINS])
    if not accounts.is_real(user_key):
        return every
    real = venue.tradable(user_key)
    return [c for c in every if c in real] + [c for c in real if c not in every]


def permission_json(session: Session, user: User, now: datetime) -> dict[str, Any]:
    """The API's Permission. When none is active, coins and caps show what a grant would give (no caps). A cap of
    None is no cap."""
    p = session.get(Permission, user.key)
    status = "none" if p is None else p.status
    if p is not None and status == "active" and (p.expires_at is None or p.expires_at <= now):
        status = "expired"
    active = p is not None and status == "active"
    return {"status": status,
            "allowedCoins": p.allowed_coins if p and active else grant_coins(user.key),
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
          max_per_day_cents: int | None = None) -> Permission:
    """Turns the permission on for 90 days. A cap left out (None) is no cap, even when the user set limits (trades
    stop at the limits anyway). A cap is never above the user's own limit. Does not commit."""
    real = accounts.is_real(user.key)
    if real:  # never above Osprey's own caps for real money; one left out is that cap
        real_trade, _total, real_day = real_gate.caps_cents()
        max_per_trade_cents = min(max_per_trade_cents or real_trade, real_trade)
        max_per_day_cents = min(max_per_day_cents or real_day, real_day)
    trade = _cap(max_per_trade_cents, user.max_per_trade_cents)
    day = _cap(max_per_day_cents, user.max_per_day_cents)
    if (trade is not None and trade < MIN_ORDER_CENTS) or (trade is not None and day is not None and day < trade):
        raise bad_request("bad_cap", "The most per trade must be at least $1 and no more than the most per day.")
    p = session.get(Permission, user.key)
    if p is None:
        p = Permission(user_key=user.key)
        session.add(p)
    coins = grant_coins(user.key)
    p.status, p.allowed_coins, p.max_per_trade_cents, p.max_per_day_cents = "active", coins, trade, day
    p.granted_at, p.expires_at, p.revoked_at, p.reminded_at = now, now + timedelta(days=DAYS), None, None
    ends = f"Ends on {p.expires_at.day} {p.expires_at:%b %Y}."
    if accounts.is_coinbase(user.key):
        detail = (f"Real money. Buys and sells any coin Coinbase trades against dollars, in your own Coinbase; "
                  f"{_caps_text(trade, day)}. Osprey can never send money out of it. {ends}")
    elif real:
        s = get_settings()
        detail = (f"Real money. Swaps only, through CoW Protocol on Base, in {', '.join(coins)}; "
                  f"{_caps_text(trade, day)}. "
                  f"Osprey's key ({s.privy_auth_key_id}) signs them within its Privy policy ({s.privy_policy_id}), "
                  f"which never lets money be sent out of your wallet. {ends}")
    else:
        detail = (f"Swaps only, in {', '.join(coins)}; {_caps_text(trade, day)}. "
                  f"Money can never leave your wallet. {ends} Paper money only.")
    ledger.add_entry(session, user_key=user.key, kind="permission_granted", now=now,
                     title="Auto-trading permission turned on", detail=detail)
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
