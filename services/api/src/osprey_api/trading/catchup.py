"""Catch-up (spec section 7): a strategy's money follows its latest targets, even when something stopped a trade.

A trade toward a sleeve's latest target that the system stopped (a pause, the auto-trading permission, live prices,
slippage, a failed check, the platform's emergency stop, the strategy on hold) is owed: one CatchUp row per sleeve and
coin, replaced by the strategy's next decision for that coin. It is made at today's price, through subscriptions.emit
(the sizing every strategy trade uses), once the cause clears: on Resume, a permission grant, a subscription's resume
or mode change. Passing causes (all but a pause or the permission) are also retried every 5 minutes, for at most 24
hours (then one inbox note). A buy the fee budget slowed (trading/feebudget.py) is made by the same retry job once the
budget allows, within a week, with the strategy's next buy if that comes first (the same moment counts once), or at
once when the customer raises the budget. Nothing the customer declined is owed: a
skipped or expired approval, a stopped subscription. A retry stopped again for the same reason writes nothing new.
Recurring buys keep their own retries (freepool/recurring.py) in the same table.
"""

import logging
from collections.abc import Callable, Collection
from datetime import datetime, timedelta

from osprey_strategies import by_slug
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import accounts, ledger, scheduler
from ..models import Approval, CatchUp, SignalReceived, Subscription
from ..realcrypto import swaps as real_swaps
from . import feebudget, subscriptions  # (subscriptions is imported in a cycle: used at call time only)

log = logging.getLogger(__name__)
RETRY_HOURS = 24
UNKNOWN = "swap_unknown"  # realcrypto/worker.py
UNKNOWN_FOR = timedelta(hours=24)  # reconciliation's LOOK_FOR
# What clears each cause, said on the trade that is not made (strategy trades only).
WAITING = {"paused": "The strategy catches up when you resume.",
           "subscription_paused": "It catches up when you turn the strategy back on.",
           "no_permission": "The strategy catches up when you do.",
           "permission_coin": "The strategy catches up when you do.",
           "permission_trade_cap": "The strategy catches up if you turn it on again with a higher cap, or none.",
           "permission_day_cap": "The strategy catches up if you turn it on again with a higher cap, or none.",
           # real money for crypto (realcrypto/): turned off, or a swap cancelled when it was; the wallet short
           "real_money_off": "It catches up when you turn real money for crypto back on.",
           "wallet_short": "It catches up when your wallet on Base matches Osprey's books again and you resume.",
           # a swap not sent yet when its mode or settings changed: made again in the new mode (settings: dropped)
           "source_changed": "It catches up in the strategy's new mode.",
           # a swap whose outcome isn't known: nothing makes it again until reconciliation finds it (booked) or a day
           # passes without it (then a passing swap_failed, retried as usual)
           UNKNOWN: "It's tried again if the swap doesn't show up on Base within a day."}
PASSING = {"prices_offline": "The strategy tries again every 5 minutes.",
           "price_moved": "The strategy tries again at the new price within 5 minutes.",
           "check_failed": "The strategy tries again every 5 minutes.",
           # owner decision, 2026-11-30: the emergency stop and a strategy on hold are retried too
           "kill_switch": "The strategy tries again every 5 minutes until trading is back on.",
           "strategy_halted": "It tries again every 5 minutes until the strategy is back on.",
           # real money for crypto: a swap on Base that didn't go through (nothing was swapped)
           "swap_failed": "The strategy tries again every 5 minutes.",
           "swap_expired": "The strategy tries again every 5 minutes.",
           "quote_failed": "The strategy tries again every 5 minutes.",
           "price_gap": "The strategy tries again every 5 minutes.",
           "chain_offline": "The strategy tries again every 5 minutes.",
           "signer_offline": "The strategy tries again every 5 minutes.",
           "gas_low": "The strategy tries again every 5 minutes, once the wallet has ETH for network fees.",
           "no_cash": "The strategy tries again every 5 minutes."}
# Slowed, not stopped: retried once the fee budget allows (at most a week), never given up.
SLOWED = {"fee_budget": "It catches up then, or sooner if you raise the budget, in one trade at that day's price."}
LATER = WAITING | PASSING | SLOWED
# The why line of a trade a retry makes, by the cause it got past.
RETRIED = {"prices_offline": "Retried: live prices are back.",
           "price_moved": "Retried at today's price (it had moved too far before).",
           "check_failed": "Retried: our check failed the first time.",
           "kill_switch": "Retried: trading is back on.",
           "strategy_halted": "Retried: the strategy is back on.",
           "fee_budget": "Made after waiting for the fee budget.",
           "swap_failed": "Retried: the swap on Base didn't go through before.",
           "swap_expired": "Retried: the swap on Base couldn't be sent in time before.",
           "quote_failed": "Retried: 0x had no usable quote before.",
           "price_gap": "Retried: 0x's price was too far from Coinbase's before.",
           "chain_offline": "Retried: the Base network is back.",
           "signer_offline": "Retried: Privy is back.",
           "gas_low": "Retried: the wallet has ETH for network fees again.",
           "no_cash": "Retried: the wallet's USDC was short before."}
AFTER = {"resume": "Made after you resumed trading.",
         "grant": "Made after you turned on the auto-trading permission.",
         "subscription": "Made after you turned this strategy back on.",
         "budget": "Made after you raised the fee budget.",
         "real_on": "Made after you turned real money for crypto back on."}
# Each trigger's own signal ids (`<tag>-<subscription>-<unix seconds>-<coin>`, at most 64 characters): the same trigger
# twice at once trades once; another trigger right after a blocked one still tries.
TAGS = {"resume": "resume", "grant": "grant", "subscription": "sub-on", "mode": "mode", "retry": "retry",
        "budget": "budget", "real_on": "real-on"}
GAVE_UP = {"prices_offline": "live prices were offline", "price_moved": "the price kept moving too far",
           "check_failed": "our check kept failing", "kill_switch": "trading stayed on hold for everyone",
           "strategy_halted": "the strategy stayed on hold", "swap_failed": "the swap on Base kept failing",
           "swap_expired": "the swap on Base couldn't be sent in time", "quote_failed": "0x had no usable quote",
           "price_gap": "0x's price stayed too far from Coinbase's", "chain_offline": "the Base network was offline",
           "signer_offline": "Privy was offline", "gas_low": "the wallet had no ETH for network fees",
           "no_cash": "the wallet's USDC was short"}


def key_of(sub_id: str, coin: str) -> str:
    return f"{sub_id}:{coin}"


def note(session: Session, sub: Subscription, coin: str, target: float, why: str, code: str | None,
         now: datetime, retry: bool = False) -> None:
    """Records what became of a trade toward `target` of `coin` in the sleeve: owed when `code` is a cause we wait
    for or retry; otherwise (made, waiting for an OK, not needed, or stopped for a reason we don't retry) nothing is
    owed. A retry keeps the trade's own why and target. Does not commit."""
    row = session.get(CatchUp, key_of(sub.id, coin))
    if code not in LATER:
        if row is not None:
            session.delete(row)
        return
    if row is None:
        row = CatchUp(key=key_of(sub.id, coin), user_key=sub.user_key, account_id=sub.account_id,
                      subscription_id=sub.id, coin=coin, target_share=target, why=base_why(why), since=now)
        session.add(row)
    elif not retry:  # a newer decision replaces it
        row.target_share, row.why, row.since = target, base_why(why), now
    elif code in PASSING and row.cause not in PASSING:  # the 24 hours start when the cause becomes a passing one
        row.since = now
    row.cause, row.updated_at = code, now


def note_approval(session: Session, a: Approval, code: str | None, now: datetime) -> None:
    """Records what became of a strategy's waiting trade (as `note`), only if it is toward the sleeve's latest target
    for its coin: an older decision's trade never replaces or clears what a newer one left owed. Does not commit."""
    sub = session.get(Subscription, a.subscription_id) if a.subscription_id else None
    sig = session.get(SignalReceived, a.signal_id) if a.signal_id else None
    if sub is not None and sig is not None and (sub.targets or {}).get(a.coin, sig.target_share) == sig.target_share:
        note(session, sub, a.coin, sig.target_share, a.why, code, now)


def note_cancelled(session: Session, a: Approval, now: datetime) -> None:
    """A strategy's waiting trade cancelled by Pause everything is owed: asked again after Resume. Not one that had
    already run out of time (the customer let it expire)."""
    if a.expires_at > now:
        note_approval(session, a, "paused", now)


def forget(session: Session, sub_id: str) -> None:
    """Drops what a subscription was owed (stopped, or its settings changed). Does not commit."""
    for row in session.scalars(select(CatchUp).where(CatchUp.subscription_id == sub_id)):
        session.delete(row)


def base_why(why: str) -> str:
    """The why line without the words a catch-up put in front of it."""
    while why.startswith(("Made after ", "Retried")) and ". " in why:
        why = why.split(". ", 1)[1]
    return why


def catch_up(session: Session, user_key: str, now: datetime, trigger: str, sub_id: str | None = None) -> None:
    """After `trigger` ("resume", "grant", "subscription", "mode", "budget" or "real_on") cleared what stopped them,
    makes the trades the user's strategies (or one) are owed, at today's prices, in each one's mode. Commits."""
    acc = accounts.current_account(session, user_key, now)
    q = select(CatchUp.subscription_id).where(CatchUp.account_id == acc.id, CatchUp.subscription_id.is_not(None))
    if sub_id is not None:
        q = q.where(CatchUp.subscription_id == sub_id)
    for sid in sorted({s for s in session.scalars(q) if s}):
        try:
            _sleeve(session, sid, now, TAGS[trigger], lambda sub, _row: _after(trigger, sub))
        except Exception:  # one sleeve failing must not stop the others
            log.exception("catch-up of subscription %s failed", sid)
            session.rollback()


def _after(trigger: str, sub: Subscription) -> str:
    if trigger == "mode":
        return f"Made after you switched to {subscriptions.MODES[sub.mode]}."
    return AFTER[trigger]


def _sleeve(session: Session, sub_id: str, now: datetime, tag: str, prefix: Callable[[Subscription, CatchUp], str],
            causes: Collection[str] | None = None) -> None:
    """Trades one sleeve to what it is owed (re-read under the account lock, so two triggers at once trade once, and
    the retry job gives up only on what is still 24 hours old). With `causes`, only those (a slowed buy once the fee
    budget allows it). In Approve mode a coin whose trade already waits for
    an OK is not asked again yet: it stays owed. Commits."""
    sub = session.get(Subscription, sub_id, populate_existing=True)
    if sub is None:
        return
    with accounts.account_lock(sub.account_id):
        session.refresh(sub)
        rows = list(session.scalars(select(CatchUp).where(CatchUp.subscription_id == sub_id)
                                    .execution_options(populate_existing=True)))
        if sub.status == "stopped":
            forget(session, sub_id)
            rows = []
        rows = [r for r in rows if r.cause != UNKNOWN]  # it may have run: never made again until it's known
        if causes is not None:  # the retry job (passing causes, none past 24 hours), or slowed buys only
            rows = [r for r in rows if r.cause in causes and (r.cause not in SLOWED or not _slowed(session, sub, now))]
            for r in [r for r in rows if r.cause in PASSING and now - r.since >= timedelta(hours=RETRY_HOURS)]:
                _give_up(session, r, now)
                rows.remove(r)
        if sub.status != "active":  # paused: it waits for the subscription's resume
            for r in rows:
                r.cause = "subscription_paused"
            rows = []
        if rows and sub.mode == "approve":
            waiting = set(session.scalars(select(Approval.coin).where(Approval.pool_key == sub.id,
                                                                      Approval.status.in_(("pending", "sending")))))
            rows = [r for r in rows if r.coin not in waiting]
        if rows and accounts.is_real(sub.user_key):  # a coin with a swap on its way to Base waits for it
            on_way = {w.coin for w in real_swaps.active(session, sub.account_id, pool_key=sub.id)}
            rows = [r for r in rows if r.coin not in on_way]
        if not rows:
            session.commit()
            return
        targets = {r.coin: float(r.target_share or 0.0) for r in rows}
        whys = {r.coin: f"{prefix(sub, r)} {r.why}" for r in rows}
        quiet = {r.coin: r.cause for r in rows}
        subscriptions.emit(session, sub, targets, whys, now, tag, quiet=quiet)


def _slowed(session: Session, sub: Subscription, now: datetime) -> bool:
    """The fee budget still holds a buy back."""
    pool = accounts.get_pool(session, sub.account_id, sub.id)
    value = accounts.pool_value_cents(session, pool) if pool else None
    return feebudget.status(session, sub, pool.id if pool else None, value, now).blocks(now)


def retry_due(session: Session, now: datetime) -> None:
    """Job: retries every sleeve's trades owed for a passing cause (live prices, slippage, a failed check, the emergency
    stop, the strategy on hold); after 24 hours, gives up with one inbox note (the strategy's next decision trades as
    usual). Makes the buys the fee budget slowed once it allows them. A swap whose outcome stayed unknown for a day
    (reconciliation didn't find it) becomes a passing swap_failed, retried from then."""
    for row in session.scalars(select(CatchUp).where(CatchUp.cause == UNKNOWN,
                                                    CatchUp.updated_at <= now - UNKNOWN_FOR)).all():
        row.cause, row.since, row.updated_at = "swap_failed", now, now
    session.commit()
    sids = session.scalars(select(CatchUp.subscription_id).where(CatchUp.subscription_id.is_not(None),
                                                                CatchUp.cause.in_([*PASSING, *SLOWED])))
    for sid in sorted({s for s in sids if s}):
        try:
            _sleeve(session, sid, now, TAGS["retry"], lambda _sub, row: RETRIED[row.cause], [*PASSING, *SLOWED])
        except Exception:
            log.exception("catch-up retry of subscription %s failed", sid)
            session.rollback()


def with_this_buy(session: Session, sub_id: str, now: datetime) -> None:
    """After a strategy's own decision made (or asked for) a trade: the buys its fee budget held back go now too, as
    the same moment counts once. Otherwise a new decision right after the week ends would take the week's buy before
    the retry job, and they would wait another week. Nothing while the budget still holds them. Commits."""
    if session.scalar(select(CatchUp.key).where(CatchUp.subscription_id == sub_id, CatchUp.cause.in_(SLOWED))):
        _sleeve(session, sub_id, now, TAGS["retry"], lambda _sub, row: RETRIED[row.cause], list(SLOWED))
    else:
        session.commit()


def _give_up(session: Session, row: CatchUp, now: datetime) -> None:
    sub = session.get(Subscription, row.subscription_id) if row.subscription_id else None
    if sub is not None and sub.status != "stopped":
        name = by_slug(sub.strategy).spec.name
        share = f"{(row.target_share or 0) * 100:.0f}%"
        cause = GAVE_UP.get(row.cause, "it kept failing")
        ledger.add_inbox(session, user_key=row.user_key, kind="catch_up_stopped", now=now,
                         title=f"{name}: a trade wasn't made",
                         body=f"It wanted {share} of its money in {row.coin}, but {cause}. We tried every 5 minutes "
                              "for 24 hours and stopped. It trades again at the strategy's next change.")
    session.delete(row)


scheduler.register("catch_up_retries", 300, retry_due)
