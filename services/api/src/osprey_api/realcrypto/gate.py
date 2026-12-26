"""Real money for crypto: who may use it, each person's real book, the crypto switch, and whether it may be on.

- Who (may_use): the owner (REAL_MONEY_PRIVY_DID) and the customers REAL_MONEY_CRYPTO_INVITED_DIDS lets in: the Privy
  DIDs it names, or `all` for everyone who logs in. Empty: the owner alone. Each trades only from their own Privy
  wallet, within the same caps.
- The real book. A request with the header X-Osprey-Book: real and a verified Privy token of someone who may use it
  is the user "real:<did>" (users.kind "real"; auth.current_user). It has its own account, starting at $0 and never at
  pretend cash, and its own free pool, sleeves, limits, pause, permission, approvals, Activity and inbox. Anyone else
  with the header gets 403; a route that isn't on the real book refuses the header (main.REAL_ROUTES). It needs only
  the DID, not stocks' real money (a live Alpaca account).
- The switch (real_wallets.crypto_on), kept on the server, one a person. They turn it on by typing REAL MONEY, and
  only when the config is complete (config_reasons) and Osprey's online check of their wallet passes (set_checker: the
  RPC is on chain 8453, their wallet is found, the coins check out, Osprey's signer is on the wallet with exactly
  PRIVY_POLICY_ID, and the policy is owned by PRIVY_POLICY_OWNER_ID). Without a check, it stays off (fail closed).
  They turn it off with one tap; the admin can turn everyone's off, never on. Off: swaps not sent yet are cancelled,
  nothing new is sent and nothing is sold; a swap already sent is still followed and booked.
- The first time it is turned on, the real book gets a 10% daily and 20% weekly loss limit unless one is set (they
  pause automatic trades and sell nothing; the person can change them).
- At each start (main.create_app), a switch left on while the config is incomplete, or for someone who may not use it
  now, or turned on during a dry run that has since ended (REAL_MONEY_CRYPTO_DRY_RUN=0), is turned off for good
  (turn_off_where_not_set_up). After fixing .env, or to go live, they type REAL MONEY again.
- Alerts they must act on (it was turned off by Osprey, a swap is stuck, the wallet is short) go to the
  real book's inbox and a copy to the person's own inbox (alert), so the bell shows them there too. GET /real-money
  off the real book says how many real-book messages are unread and trades wait for an OK.
"""

import math
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import accounts, ledger, realmoney
from ..clock import get_clock
from ..config import crypto_missing, get_settings
from ..errors import ApiError, bad_request, not_found
from ..models import (
    Approval,
    InboxMessage,
    LiveBrokerConnection,
    RealMoneySwitch,
    RealSwap,
    RealWallet,
    User,
    iso,
)
from ..money import to_cents, usd, value_cents_of
from ..prices import get_prices
from . import book, coins, swaps

BOOK_HEADER = "x-osprey-book"  # "real" selects the person's real book; only the app's REAL MONEY mode sends it
REAL_BOOK = "real"
CONFIRM = realmoney.CONFIRM  # what they type to turn it on, as for stocks
NOT_SET_UP = "Real money for crypto isn't set up on this server right now."
MAX_GAP_PCT = 5.0  # REAL_MONEY_CRYPTO_MAX_GAP_PCT above this reads as a typo: off
PRESET_LOSS_LIMITS = (10.0, 20.0)  # daily, weekly (percent), the first time crypto is turned on
RECENT = timedelta(hours=24)  # GET /real-money's recentSwaps


@dataclass(frozen=True)
class Reason:
    """Why real money for crypto can't be on: a code and a plain sentence (never a secret)."""

    code: str
    message: str

    def to_json(self) -> dict[str, str]:
        return {"code": self.code, "message": self.message}


@dataclass(frozen=True)
class WalletCheck:
    """What the online check found: why it can't be on (empty when it can), and the person's wallet from Privy."""

    reasons: tuple[Reason, ...] = ()
    wallet_id: str | None = None
    address: str | None = None
    policy_hash: str | None = None


Checker = Callable[[str], WalletCheck]  # a person's DID -> what Privy and the chain say now
_checker: Checker | None = None


def set_checker(checker: Checker | None) -> None:
    """The online check (set by main.create_app; a fake in tests). None: nothing can turn it on."""
    global _checker
    _checker = checker


# --- who ---

def real_user_key(did: str) -> str:
    return accounts.REAL_PREFIX + did


def did_of(user_key: str) -> str:
    return user_key.removeprefix(accounts.REAL_PREFIX)


def invited(did: str) -> bool:
    """A customer REAL_MONEY_CRYPTO_INVITED_DIDS lets in (the owner too, when it names the owner or says `all`)."""
    return realmoney.on_list(get_settings().real_money_crypto_invited_dids, did)


def may_use(did: str) -> bool:
    """Whether this Privy DID may open its real book: the owner's (REAL_MONEY_PRIVY_DID) or an invited customer's."""
    return realmoney.is_owner("privy:" + did) or invited(did)


def is_open(user_key: str) -> bool:
    """A real book whose person may use real money for crypto now."""
    return accounts.is_real(user_key) and may_use(did_of(user_key))


def allowed(user_key: str) -> bool:
    """For /me: this person (their own Privy user, or their real book) may use real money for crypto."""
    return is_open(user_key) or (user_key.startswith("privy:") and may_use(user_key.removeprefix("privy:")))


def started(session: Session, user_key: str) -> bool:
    """For /me, the same in each of a person's books: they have a real-money account here (their own live Alpaca
    account is connected, or they have turned real money on for stocks or crypto), so the app opens on real money.
    Until then it opens on their paper account (owner, 2026-12-24)."""
    did = user_key.partition(":")[2]
    own = "privy:" + did
    return (session.get(LiveBrokerConnection, own) is not None or session.get(RealMoneySwitch, own) is not None
            or crypto_started(session, user_key))


def crypto_started(session: Session, user_key: str) -> bool:
    """For /me: they have turned real money on for crypto at least once, so the app opens on that side. Someone who
    may use crypto but only ever started stocks opens on stocks."""
    return session.get(RealWallet, real_user_key(user_key.partition(":")[2])) is not None


# --- config and the switch's state ---

def config_reasons() -> list[Reason]:
    """What is missing from the server's config (.env), by name only. Empty: complete."""
    s = get_settings()
    out = []
    if realmoney.owner_did() is None and not s.real_money_crypto_invited_dids:
        out.append(Reason("not_set_up", "Neither REAL_MONEY_PRIVY_DID nor REAL_MONEY_CRYPTO_INVITED_DIDS is set on "
                                        "the server."))
    missing = crypto_missing(s)
    if missing:
        out.append(Reason("config_missing", f"Not set on the server: {', '.join(missing)}."))
    trade, total, day = (s.real_money_crypto_max_trade_usd, s.real_money_crypto_max_total_usd,
                         s.real_money_crypto_max_day_usd)
    if (min(trade, total, day) <= 0 or trade > total or trade > day
            or not 0 < s.real_money_crypto_max_gap_pct <= MAX_GAP_PCT):
        out.append(Reason("bad_caps", "A REAL_MONEY_CRYPTO_* value isn't a plain number above 0 or is out of range."))
    if s.privy_policy_owner_id and s.privy_policy_owner_id in (s.privy_app_id, s.privy_auth_key_id):
        out.append(Reason("bad_policy_owner", "PRIVY_POLICY_OWNER_ID must be its own key quorum, not the app or "
                                              "Osprey's signing key (PRIVY_AUTH_KEY_ID)."))
    if not coins.tradable():
        out.append(Reason("no_coins", "REAL_MONEY_CRYPTO_COINS leaves no coin to trade."))
    return out


def configured() -> bool:
    return not config_reasons()


def _reasons_for(user_key: str) -> list[Reason]:
    """config_reasons as this person may read them: the owner sees what is missing, a customer only that it's off."""
    reasons = config_reasons()
    if reasons and did_of(user_key) != realmoney.owner_did():
        return [Reason("not_set_up", NOT_SET_UP)]
    return reasons


def _row(session: Session, user_key: str) -> RealWallet | None:
    return session.get(RealWallet, user_key, populate_existing=True)


def crypto_on(session: Session, user_key: str) -> bool:
    """Whether a real book may trade now: its switch is on, its person may use it and the config is complete. With
    any of it gone the switch reads as off."""
    if not is_open(user_key) or not configured():
        return False
    row = _row(session, user_key)
    return row is not None and row.crypto_on


def _check(did: str) -> WalletCheck:
    if _checker is None:
        return WalletCheck((Reason("not_checked", "Osprey can't check your wallet and its key on this server yet."),))
    found = _checker(did)
    if not found.reasons and not (found.wallet_id and found.address):
        return WalletCheck((Reason("no_wallet", "Your wallet wasn't found in Privy."),))
    return found


def caps_cents() -> tuple[int, int, int]:
    """(the most a buy, the most in coins, the most traded a day), in cents."""
    s = get_settings()
    return (to_cents(s.real_money_crypto_max_trade_usd), to_cents(s.real_money_crypto_max_total_usd),
            to_cents(s.real_money_crypto_max_day_usd))


# --- the routes ---

def status_json(session: Session, user: User) -> dict[str, Any]:
    """GET /real-money. Off the real book: {allowed, crypto: null}, and for someone who may use it their real book's
    unread messages and trades waiting for an OK (realBook). On it: the switch, the caps and how much of them is used,
    the wallet as last reconciled, Osprey's key, and the swaps on their way and of the last day, from what the server
    has stored (nothing is asked of Privy or the chain here)."""
    if not is_open(user.key):
        out: dict[str, Any] = {"allowed": allowed(user.key), "crypto": None}
        if out["allowed"]:
            out["realBook"] = _waiting_json(session, real_user_key(user.key.removeprefix("privy:")))
        return out
    s = get_settings()
    now = get_clock().now()
    row = _row(session, user.key)
    reasons = _reasons_for(user.key)
    trade, total, day = caps_cents()
    return {"allowed": True, "crypto": {
        "on": crypto_on(session, user.key), "ready": not reasons, "reasons": [r.to_json() for r in reasons],
        "caps": {"maxTradeUsd": usd(trade), "maxTotalUsd": usd(total), "maxDayUsd": usd(day),
                 "maxGapPct": s.real_money_crypto_max_gap_pct},
        "coins": coins.json_list(), "chainId": coins.CHAIN_ID, "dryRun": s.real_money_crypto_dry_run,
        "wallet": _wallet_json(session, row) if row is not None and row.address else None,
        "signer": ({"id": s.privy_auth_key_id, "policyId": s.privy_policy_id,
                    "ok": bool(row is not None and row.crypto_on and row.signer_ok_at),
                    "checkedAt": iso(row.signer_ok_at) if row is not None else None}
                   if s.privy_auth_key_id and s.privy_policy_id else None),
        "changedAt": iso(row.changed_at) if row is not None else None,
        **_used_json(session, user.key),
        "activeSwaps": [book.to_json(w) for w in session.scalars(
            select(RealSwap).where(RealSwap.user_key == user.key, RealSwap.status.in_(swaps.ACTIVE))
            .order_by(RealSwap.queue_no))],
        "recentSwaps": [book.to_json(w) for w in session.scalars(
            select(RealSwap).where(RealSwap.user_key == user.key, RealSwap.status.not_in(swaps.ACTIVE),
                                   RealSwap.done_at > now - RECENT).order_by(RealSwap.done_at.desc()).limit(10))],
    }}


def _waiting_json(session: Session, real_key: str) -> dict[str, Any]:
    """What waits for someone on their real book while the app shows another: unread messages, trades to approve, and
    whether crypto is on."""
    unread = session.scalar(select(func.count()).select_from(InboxMessage).where(
        InboxMessage.user_key == real_key, InboxMessage.read.is_(False))) or 0
    approvals = session.scalar(select(func.count()).select_from(Approval).where(
        Approval.user_key == real_key, Approval.status == "pending")) or 0
    return {"unread": int(unread), "approvals": int(approvals), "cryptoOn": crypto_on(session, real_key)}


def alert(session: Session, user_key: str, *, kind: str, title: str, body: str, now: datetime,
          dedupe_key: str | None = None) -> None:
    """A note the person must see: in the real book's inbox, and a copy in their own inbox, so the bell shows it
    whichever book the app is on. Does not commit."""
    if ledger.add_inbox(session, user_key=user_key, kind=kind, title=title, body=body, now=now,
                        dedupe_key=dedupe_key) is None:
        return
    if accounts.is_real(user_key):
        ledger.add_inbox(session, user_key="privy:" + did_of(user_key), kind=kind, title=f"Real money: {title}",
                         body=body, now=now, dedupe_key=None if dedupe_key is None else f"{dedupe_key}:owner")


def _wallet_json(session: Session, row: RealWallet) -> dict[str, Any]:
    """The wallet as the last reconciliation read it (nothing is asked of the chain here): balances in coins, whether
    it matches Osprey's books (the difference in dollars per coin, null where it has no price now), the last USDC that
    came in from outside (the app matches a payment by bank or card with it) and, for the owner while
    REAL_MONEY_CRYPTO_DEPOSIT_TEST=1, that such a payment is a test."""
    from .reconcile import received_usdc  # (it imports this module)

    balances = None
    if row.balances is not None:
        balances = {c.coin: float(Decimal(row.balances.get(c.coin, "0")) / 10**c.decimals)
                    for c in coins.watched(row.balances)}
    return {"address": row.address, "id": row.wallet_id, "balances": balances,
            "matchesBooks": None if row.reconcile_status is None else row.reconcile_status == "ok",
            "status": row.reconcile_status,
            "diff": {coin: d.get("usd") for coin, d in (row.diff or {}).items()},
            "reconciledAt": iso(row.reconciled_at),
            "received": [{"at": iso(e.at), "usd": usd(e.amount_cents)} for e in received_usdc(session, row.user_key)],
            "depositTest": (get_settings().real_money_crypto_deposit_test
                            and did_of(row.user_key) == realmoney.owner_did())}


def _used_json(session: Session, user_key: str) -> dict[str, Any]:
    """How much of the caps is used: coins at today's prices plus buys on their way (of the most in coins), and
    traded today plus swaps on their way (of the most a day)."""
    from ..trading.execute import traded_today_cents  # (trading imports this module)

    now = get_clock().now()
    acc = accounts.current_account(session, user_key, now)
    prices = get_prices().latest_prices()
    held: dict[str, int] = {}
    for pool in accounts.open_pools(session, acc.id):
        for coin, q in accounts.holdings(session, pool.id).items():
            held[coin] = held.get(coin, 0) + q
    in_coins = math.ceil(sum((value_cents_of(q, prices[c]) for c, q in held.items() if c in prices), Decimal(0)))
    in_coins += swaps.buy_cents(session, acc.id)
    today = traded_today_cents(session, user_key, now) + swaps.active_value_cents(session, acc.id, prices)
    return {"usedTotalUsd": usd(in_coins), "usedTodayUsd": usd(today)}


def switch(session: Session, user: User, on: bool, confirm: str | None, now: datetime) -> None:
    """POST /real-money/crypto: someone turns it on for their own wallet (`confirm` exactly REAL MONEY, the config
    complete and the online check passed) or off. Off a real book that may use it: 404, as for a path that doesn't
    exist. Commits."""
    if not is_open(user.key):
        raise not_found()
    acc = accounts.current_account(session, user.key, now)
    with accounts.account_lock(acc.id):
        row = _row(session, user.key)
        if not on:
            if row is not None and row.crypto_on:
                _off(session, row, acc.id, now, "owner")
                session.commit()
            return
        if confirm != CONFIRM:
            raise bad_request("real_money_confirm", f"Type {CONFIRM} to turn on real money for crypto.")
        if row is not None and row.crypto_on and configured():
            return
        reasons = _reasons_for(user.key)
        if reasons:
            why = reasons[0].message
            raise ApiError(503, "real_money_off", why if why == NOT_SET_UP else f"{NOT_SET_UP} {why}")
        found = _check(did_of(user.key))
        if found.reasons:
            raise ApiError(409, "real_money_not_ready", " ".join(r.message for r in found.reasons))
        first = row is None
        if row is None:
            row = RealWallet(user_key=user.key, privy_did=did_of(user.key), changed_by="owner", changed_at=now,
                             created_at=now)
            session.add(row)
        row.wallet_id, row.address, row.policy_hash = found.wallet_id, found.address, found.policy_hash
        row.crypto_on, row.changed_at, row.changed_by, row.signer_ok_at = True, now, "owner", now
        row.on_in_dry_run = get_settings().real_money_crypto_dry_run
        trade, total, day = (realmoney._dollars(c) for c in caps_cents())
        ledger.add_entry(session, user_key=user.key, account_id=acc.id, kind="real_money", now=now,
                         title="Turned on real money for crypto",
                         detail=f"Swaps on Base from your own wallet, signed by Osprey's key within its policy: at "
                                f"most {trade} a swap, {total} in coins and {day} traded a day. Coins: "
                                f"{', '.join(coins.tradable())}.")
        if first:
            _preset_loss_limits(session, user, acc.id, now)
        session.commit()
    from ..trading import catchup  # (catchup imports the router, which imports this module)

    catchup.catch_up(session, user.key, now, "real_on")  # what strategies are owed since it was turned off


def _preset_loss_limits(session: Session, user: User, account_id: str, now: datetime) -> None:
    daily, weekly = PRESET_LOSS_LIMITS  # (a pause stops new automatic trades, rules' stop-losses included)
    parts = []
    if user.daily_loss_limit_pct is None:
        user.daily_loss_limit_pct = daily
        parts.append(f"daily loss limit {daily:g}%")
    if user.weekly_loss_limit_pct is None:
        user.weekly_loss_limit_pct = weekly
        parts.append(f"weekly loss limit {weekly:g}%")
    if parts:
        text = ", ".join(parts)
        ledger.add_entry(session, user_key=user.key, account_id=account_id, kind="limits_changed", now=now,
                         title="Limits changed",
                         detail=f"{text[:1].upper()}{text[1:]}, set when you turned on real money for crypto. They "
                                "pause automatic trades and sell nothing; while paused, rules' stop-losses don't sell "
                                "either (a sell already under way finishes). You can change them.")


def _off(session: Session, row: RealWallet, account_id: str, now: datetime, by: str, reason: str = "") -> None:
    """Turns the switch off: swaps not sent yet are cancelled, nothing is sold. Does not commit; hold the lock."""
    row.crypto_on, row.changed_at, row.changed_by = False, now, by
    why = {"owner": "", "admin": "Osprey turned it off. ",
           "start": "Real money for crypto isn't set up on the server any more, so it was turned off. ",
           "live": "The dry run ended, so it was turned off: type REAL MONEY again to swap real money. ",
           "health": f"Osprey turned it off: {reason} " if reason else "Osprey turned it off after a check failed. ",
           }.get(by, "")
    n = book.cancel_queued(session, row.user_key, now, "real_money_off",
                           "Real money for crypto was turned off before this swap was sent. Nothing was swapped.")
    cancelled = f" {n} swap{'s' if n != 1 else ''} not sent yet {'were' if n != 1 else 'was'} cancelled." if n else ""
    ledger.add_entry(session, user_key=row.user_key, account_id=account_id, kind="real_money", now=now,
                     title="Turned off real money for crypto",
                     detail=f"{why}Nothing new is sent and nothing was sold.{cancelled} Swaps already sent to Base "
                            "finish and are recorded.")
    if by != "owner":
        alert(session, row.user_key, kind="real_money_off", now=now, title="Real money for crypto is off",
              body=f"{why}Nothing was sold. Osprey's key is still on your wallet: Account shows how to take it off. "
                   "Turn it on again in Account when you're ready.")


def turn_off(session: Session, user_key: str, account_id: str, now: datetime, reason: str) -> None:
    """The worker turns it off when something is wrong (Privy's policy refused a swap, or coins left the wallet in a
    swap): `reason`, a plain sentence, goes in the person's inbox. Does not commit; hold the account lock."""
    row = _row(session, user_key)
    if row is not None and row.crypto_on:
        _off(session, row, account_id, now, "health", reason)


def admin_off(session: Session, now: datetime) -> int:
    """POST /admin/real-money/crypto/off: every real wallet's switch off (never on). Returns how many. Commits."""
    return _turn_off(session, now, "admin")


def turn_off_where_not_set_up(session: Session, now: datetime) -> int:
    """At each start: a switch left on while the config is incomplete, or for someone who may not use it now, is
    turned off for good; so is one turned on during a dry run that has ended (going live needs REAL MONEY typed
    again, with everything the dry run set up still in place). Commits."""
    def why(row: RealWallet) -> str | None:
        if not configured() or not is_open(row.user_key):
            return "start"
        return "live" if row.on_in_dry_run and not get_settings().real_money_crypto_dry_run else None

    return _turn_off(session, now, why)


def _turn_off(session: Session, now: datetime, by: str | Callable[[RealWallet], str | None]) -> int:
    n = 0
    for key in session.scalars(select(RealWallet.user_key).where(RealWallet.crypto_on.is_(True))).all():
        acc = accounts.current_account(session, key, now)
        with accounts.account_lock(acc.id):
            row = _row(session, key)
            who = None if row is None or not row.crypto_on else by if isinstance(by, str) else by(row)
            if row is not None and who is not None:
                _off(session, row, acc.id, now, who)
                n += 1
            session.commit()
    return n
