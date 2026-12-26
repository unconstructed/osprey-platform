"""Strategy subscriptions: subscribe (a sleeve and the starting position), change, stop, and each one's loss limit.

Default settings follow the engine's model-account signals; for custom settings (and Your own mix, always) the
engine decides with the subscription's own settings and sends the targets back (decisions.py). The API never decides.
"""

import logging
from collections.abc import Mapping
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Any

from osprey_strategies import ALL, StrategySpec, by_slug, own_mix, validate_settings
from osprey_strategies.base import mix_text
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import accounts, ledger, mixnames, risklevels, scheduler
from ..clock import get_clock
from ..errors import bad_request, not_found
from ..models import Account, Fill, ModelAccount, Pool, SignalReceived, Subscription, User, iso, strategy_halted
from ..money import moved_peak, qty, qty_dec, usd, value_cents
from ..prices import get_prices
from ..realcrypto import book as real_book
from ..realcrypto import coins as real_coins
from ..realcrypto import swaps as real_swaps
from ..risklevels import TRADE_COINS
from . import approvals, catchup, feebudget, signals
from .intent import SubmitResult

log = logging.getLogger(__name__)
MIN_ALLOCATION_CENTS = 1_000
SIGNAL_MINUTES = 15
MODES = {"auto": "Auto-trade", "approve": "Approve each trade"}


def _m(cents: int) -> str:
    return f"${cents / 100:,.2f}"


def _sentence(text: str) -> str:
    """Capital first letter (keeping names like Steady as they are) and a full stop."""
    return text[:1].upper() + text[1:] + "."


def loss_limit_options(level_id: str) -> list[int]:
    """Suggested loss limits: 5, 10, ... up to the level's drawdown budget, the last one our recommendation. The
    customer may type any other (owner, 2026-12-05)."""
    return list(range(5, int(risklevels.get_level(level_id)["drawdownBudgetPct"]) + 1, 5))


def spec_of(slug: str) -> StrategySpec:
    try:
        return by_slug(slug).spec
    except KeyError:
        raise bad_request("unknown_strategy", "We don't have that strategy.") from None


def _settings(spec: StrategySpec, settings: dict[str, Any] | None) -> dict[str, int]:
    try:
        out = validate_settings(spec, settings)
        if spec.own:
            own_mix.targets_for(out)  # your own mix: at least one coin, and at most 100% in all
        return out
    except ValueError as e:
        raise bad_request("bad_settings", str(e)) from None


def level_of(spec: StrategySpec, settings: dict[str, int]) -> str:
    """The strategy's risk level with these settings. Your own mix's comes from the mix, and one that fits no level
    is refused."""
    level = risklevels.strategy_level(spec, settings)
    if level is None:
        raise bad_request("bad_settings", f"No risk level allows {mix_text(own_mix.targets_for(settings))}. Try "
                                          "less in any one coin.")
    return level


def real_coins_only(user_key: str, spec: StrategySpec, settings: dict[str, int]) -> None:
    """The owner's real book (realcrypto/) runs only strategies whose coins are all real coins (for Your own mix, the
    coins its settings hold). Raises a 400 otherwise."""
    if not accounts.is_real(user_key):
        return
    coins = own_mix.targets_for(settings) if spec.own else dict.fromkeys(spec.coins, 1.0)
    other = [c for c, share in coins.items() if share > 0 and c != real_coins.CASH and not real_coins.is_tradable(c)]
    if other:
        raise bad_request("coin_not_real", f"{spec.name} would trade {', '.join(other)}, and real money trades only "
                                           f"{', '.join(real_coins.tradable())} for now.")


def _custom(spec: StrategySpec, settings: dict[str, int]) -> bool:
    """Decided by the engine with the subscription's own settings rather than following the model account: your own
    mix always, others with custom settings."""
    return spec.own or settings != validate_settings(spec, None)


LOSS_LIMIT_RANGE = (1, 95)


def _loss_limit(level: str, pct: float | None) -> float:
    """The typed loss limit, or the level's drawdown budget (our recommendation) when none is given."""
    if pct is None:
        return float(loss_limit_options(level)[-1])
    low, high = LOSS_LIMIT_RANGE
    if not low <= pct <= high:  # NaN fails too
        raise bad_request("bad_loss_limit", f"The loss limit must be from {low} to {high} percent.")
    return round(float(pct), 1)


def sub_json(session: Session, sub: Subscription) -> dict[str, Any]:
    """The API's Subscription, with its sleeve."""
    from .. import topups

    pool = accounts.get_pool(session, sub.account_id, sub.id)
    q = accounts.holdings(session, pool.id) if pool else {}
    cash = pool.cash_cents if pool else 0
    value = value_cents(cash, q, get_prices().latest_prices())
    now = get_clock().now()
    fees = feebudget.status(session, sub, pool.id if pool else None, value, now)
    name = mixnames.name_of(session, sub)
    return {"id": sub.id, "strategy": sub.strategy, "name": name, "mode": sub.mode,
            "allocationUsd": usd(sub.allocation_cents),
            "settings": sub.settings, "customSettings": sub.custom_settings, "lossLimitPct": sub.loss_limit_pct,
            "status": "paused" if sub.status == "paused" else "active", "pausedReason": sub.paused_reason,
            "createdAt": iso(sub.created_at), "fees30dUsd": usd(fees.fees_cents), "feeBudgetPct": fees.pct,
            "feeBudgetUsd": usd(fees.budget_cents), "nextBuyAt": iso(fees.next_buy_at(now)),
            "autoTopUp": topups.to_json(session, sub.id),
            "sleeve": {"cash": usd(cash), "qty": {c: qty(n) for c, n in q.items()}, "subscriptionId": sub.id,
                       "strategy": sub.strategy, "name": name, "allocationUsd": usd(sub.allocation_cents),
                       "valueUsd": usd(value)}}


def list_subscriptions(session: Session, user: User, now: datetime) -> list[Subscription]:
    acc = accounts.current_account(session, user.key, now)
    return list(session.scalars(select(Subscription).where(
        Subscription.account_id == acc.id, Subscription.status != "stopped").order_by(Subscription.created_at.desc())))


def get_own(session: Session, user: User, sub_id: str) -> Subscription:
    sub = session.get(Subscription, sub_id)
    if sub is None or sub.user_key != user.key or sub.status == "stopped":
        raise not_found("We couldn't find that strategy subscription.")
    return sub


def create(session: Session, user: User, now: datetime, *, strategy: str, allocation_cents: int, mode: str,
           settings: dict[str, Any] | None = None, loss_limit_pct: float | None = None,
           fee_budget_pct: float | None = None, name: str | None = None) -> Subscription:
    """Moves `allocation_cents` of free cash into a new sleeve, then takes the starting position in `mode`. No fee
    budget: the default. `name`: your own mix's. Commits."""
    spec = spec_of(strategy)
    if strategy_halted(session, spec.slug):
        raise bad_request("strategy_halted", f"{spec.name} is on hold right now, so it can't be started.")
    full = _settings(spec, settings)
    level = level_of(spec, full)
    real_coins_only(user.key, spec, full)
    limit = _loss_limit(level, loss_limit_pct)
    budget = None if fee_budget_pct is None else feebudget.checked(fee_budget_pct)
    if allocation_cents < MIN_ALLOCATION_CENTS:
        raise bad_request("too_small", "Put at least $10 into a strategy.")
    acc = accounts.current_account(session, user.key, now)
    with accounts.account_lock(acc.id):
        free = accounts.free_pool(session, acc.id)
        cash = _movable(session, free)
        if allocation_cents > cash:
            raise bad_request("not_enough_cash", f"You have {_m(cash)} of free cash"
                                                 f"{_ON_WAY if cash != free.cash_cents else ''}.")
        sub = Subscription(user_key=user.key, account_id=acc.id, strategy=spec.slug, mode=mode,
                           allocation_cents=allocation_cents, settings=full,
                           custom_settings=_custom(spec, full), loss_limit_pct=limit,
                           created_at=now, peak_cents=allocation_cents, state={}, targets={})
        session.add(sub)
        session.flush()
        if budget is not None:
            feebudget.set_pct(session, sub.id, budget)
        if spec.own:
            mixnames.save(session, sub.id, name)
        accounts.open_sleeve(session, acc.id, sub.id, allocation_cents, now)
        ledger.add_entry(session, user_key=user.key, account_id=acc.id, kind="subscription_started", now=now,
                         title=f"Started {mixnames.name_of(session, sub)}", ref_id=sub.id,
                         amount_cents=allocation_cents,
                         detail=f"{_m(allocation_cents)} moved into it from your free cash. {MODES[mode]}. "
                                + ("Your own mix, not one of ours." if spec.own else
                                   "Real money: it swaps on Base." if accounts.is_real(user.key) else
                                   "Paper money."))
        session.commit()
    starting_position(session, sub, now)
    return sub


def _state_holding(session: Session, sub: Subscription) -> dict[str, Any]:
    """decide()'s state for a subscription that leaves the model account for its own settings. The API never ran
    decide() for it, and a first run with no state can trade away what it holds (the dip buyer would sell its BTC
    and wait for a new fall), so a strategy that tracks a position gets it from the sleeve: each coin held, with the
    average price of the buys that made it, the share of the sleeve's money spent on them, and the latest one's time."""
    state_holding = by_slug(sub.strategy).state_holding
    if state_holding is None:
        return {}
    pool = accounts.get_pool(session, sub.account_id, sub.id)
    bought: dict[str, tuple[float, float, float]] = {}
    if pool is not None:
        for coin, held in accounts.holdings(session, pool.id).items():
            if held <= 0:
                continue
            left, cost, last_at = held, Decimal(0), None
            for f in session.scalars(select(Fill).where(Fill.pool_id == pool.id, Fill.coin == coin, Fill.side == "buy")
                                     .order_by(Fill.at.desc())):
                part = min(left, f.qty_e12)
                left, cost, last_at = left - part, cost + part * f.price, last_at or f.at
                if left <= 0:
                    break
            if last_at is None:
                continue
            price = float(cost / (held - left))
            spent = float(qty_dec(held)) * price
            bought[coin] = (price, spent / (spent + pool.cash_cents / 100), last_at.timestamp())
    return state_holding(bought)


def refresh_defaults(session: Session) -> None:
    """At startup. A subscription that follows the model account runs on today's defaults, so its stored settings
    say so: a default can change between versions (the dip buyer's stop-loss went from 3% to off on 2026-12-05) and
    the alpha has no migrations. Without this the app would show a setting nothing acts on. Your own mix saved
    before any coins (2026-12-06) gets a share per coin (own_mix.upgrade)."""
    for sub in session.scalars(select(Subscription).where(Subscription.custom_settings.is_(False),
                                                          Subscription.status != "stopped")):
        entry = next((e for e in ALL if e.spec.slug == sub.strategy), None)
        if entry is not None and not entry.spec.own:
            defaults = validate_settings(entry.spec, None)
            if sub.settings != defaults:
                sub.settings = defaults
    for sub in session.scalars(select(Subscription).where(Subscription.strategy == own_mix.SPEC.slug)):
        if "cryptoSharePct" in sub.settings:
            sub.settings = validate_settings(own_mix.SPEC, own_mix.upgrade(sub.settings))
            held = {c for c, t in (sub.state or {}).get("targets", {}).items() if t > 0}
            new = own_mix.targets_for(sub.settings)
            if held and set(new) == held:  # only BTC's part rounded: the same mix, so no trade for the change
                sub.state = {**sub.state, "targets": new}
    session.commit()


def _value_text(v: float, unit: str) -> str:
    """3 -> '3%', 1 -> '1 hour', 6 -> '6 hours'."""
    if unit == "%":
        return f"{v:g}%"
    return f"{v:g} {unit[:-1] if v == 1 and unit.endswith('s') else unit}".strip()


def raise_to_minimums(session: Session, now: datetime) -> None:
    """At startup. A setting's lowest value can go up between versions (owner, 2026-12-06: take-profits and
    stop-losses at least 2% from the buy price, Momentum switching at most every 6 hours, so fees don't take most of
    the gains). A subscription's own value below the new lowest moves up to it, like a change the customer made:
    what it was owed is forgotten, and Activity and the inbox say so."""
    for sub in session.scalars(select(Subscription).where(Subscription.custom_settings.is_(True),
                                                          Subscription.status != "stopped")):
        entry = next((e for e in ALL if e.spec.slug == sub.strategy), None)
        if entry is None:
            continue
        spec, settings, raised = entry.spec, dict(sub.settings), []
        for s in spec.settings:
            v = settings.get(s.key)
            if isinstance(v, int | float) and not isinstance(v, bool) and v < s.min and not (s.off and v == 0):
                settings[s.key] = s.min
                raised.append(f"{s.label} {_value_text(s.min, s.unit)} (was {_value_text(v, s.unit)})")
        if not raised:
            continue
        sub.settings, sub.custom_settings = settings, _custom(spec, validate_settings(spec, settings))
        catchup.forget(session, sub.id)
        what, name = "; ".join(raised), mixnames.name_of(session, sub)
        ledger.add_entry(session, user_key=sub.user_key, account_id=sub.account_id, kind="subscription_changed",
                         now=now, title=f"Changed {name}",
                         detail=_sentence(f"{what}: the new lowest, so fees don't take most of the gains"),
                         ref_id=sub.id)
        ledger.add_inbox(session, user_key=sub.user_key, kind="settings_raised", now=now,
                         title=f"We raised a setting of {name}",
                         body=f"{what}. That's the new lowest: below it, fees can take most of the gains. You can "
                              "change it in the strategy's settings.")
    session.commit()


def starting_position(session: Session, sub: Subscription, now: datetime) -> list[SubmitResult]:
    """Brings a new sleeve on the default settings to the engine's latest targets. Everything else starts in cash and
    waits for the engine, which is the only one that decides: a subscription on its own settings (and Your own mix)
    gets its starting position at the engine's next check, within a minute; one on the defaults before the engine
    has reported follows its first signals. Commits."""
    ma = None if sub.custom_settings else session.get(ModelAccount, sub.strategy)
    if ma is None:
        return []
    targets = {c: float(v) for c, v in (ma.targets or {}).items()}
    why = f"Starting position: {mix_text(targets)}, the same as the strategy's model account."
    return emit(session, sub, targets, why, now, "start")


def emit(session: Session, sub: Subscription, targets: dict[str, float], why: str | Mapping[str, str],
         now: datetime, tag: str, quiet: Mapping[str, str] | None = None) -> list[SubmitResult]:
    """Trades the sleeve to a decision's targets through per-subscription signals (each stored once), sells first
    so their cash can fund the buys. `why` is one line, or one per coin. A catch-up passes, per coin, the reason it
    was stopped before (`quiet`). Holds the account lock from the first write to the commit. Commits."""
    wanted = {c: float(t) for c, t in targets.items() if c in TRADE_COINS}
    quiet = quiet or {}
    results: list[SubmitResult] = []
    with accounts.account_lock(sub.account_id):
        sub.targets = {**(sub.targets or {}), **wanted}
        prices, plan = get_prices(), []
        for coin, target in wanted.items():
            reason = why if isinstance(why, str) else why[coin]
            approvals.replace_older(session, sub.id, coin, now)  # this decision replaces any older one still waiting
            quote = prices.quote(coin)
            if quote is None or (coin in quiet and prices.price(coin, now) is None):  # owed till prices are back
                catchup.note(session, sub, coin, target, reason, "prices_offline", now, coin in quiet)
                continue
            # Sized again when it runs: a buy that waits for the sells' cash still goes in the plan.
            sized = signals.size_to_target(session, sub.account_id, sub.id, coin, target, quote.price, cash_now=False)
            if sized is None:  # nothing to trade: nothing owed
                catchup.note(session, sub, coin, target, reason, None, now, coin in quiet)
            else:
                plan.append((sized[0] == "buy", coin, sized[0], quote.price, reason))
        for _, coin, side, price, reason in sorted(plan):
            sig_id = f"{tag}-{sub.id}-{int(now.timestamp())}-{coin}"
            if session.get(SignalReceived, sig_id) is not None:
                continue
            sig = SignalReceived(id=sig_id, strategy=sub.strategy, coin=coin, direction=side,
                                 target_share=wanted[coin], reason=reason, price_at_decision=price, created_at=now,
                                 received_at=now, origin="api", expires_at=now + timedelta(minutes=SIGNAL_MINUTES),
                                 subscription_id=sub.id)
            session.add(sig)
            session.flush()
            r = signals.act(session, sub, sig, now, quiet.get(coin))
            if r is not None:
                results.append(r)
        session.commit()
    return results


def update(session: Session, user: User, sub: Subscription, now: datetime, *, mode: str | None = None,
           settings: dict[str, Any] | None = None, allocation_cents: int | None = None,
           loss_limit_pct: float | None = None, fee_budget_pct: float | None = None,
           status: str | None = None, name: str | None = None) -> None:
    """Changes its name (your own mix's; empty takes it off), mode, settings (merged into the current ones),
    allocation (cash moves, nothing is sold), loss limit, fee budget or status (active | paused). Turned back on,
    switched to another mode or given a bigger fee budget, it catches up on the trades it is owed. Commits."""
    spec = spec_of(sub.strategy)
    changes: list[str] = []
    trigger = None
    added = False
    with accounts.account_lock(sub.account_id):
        if name is not None:
            if not spec.own:
                raise bad_request("bad_change", "Only your own mixes can be named.")
            old_name = mixnames.name_of(session, sub)
            mixnames.save(session, sub.id, name)
            if mixnames.name_of(session, sub) != old_name:
                changes.append(f"renamed from {old_name}")
                for a in approvals.list_approvals(session, user.key, "pending", limit=10_000):
                    if a.subscription_id == sub.id:  # the trades waiting for a yes show the new name too
                        a.source_name = mixnames.name_of(session, sub)
        if mode is not None and mode != sub.mode:
            trigger = "mode"
            sub.mode = mode
            changes.append(MODES[mode])
            # real swaps not sent yet were decided in the old mode: owed, and made again in the new one
            real_book.cancel_queued_for(session, user.key, source="strategy", source_id=sub.id, now=now,
                                        code="source_changed", reason=f"Cancelled when you switched to {MODES[mode]}.")
        if settings is not None:
            full = _settings(spec, {**sub.settings, **settings})
            if full != sub.settings:  # what the old settings' decisions left owed no longer applies
                level_of(spec, full)  # your own mix must still fit a level
                real_coins_only(user.key, spec, full)
                real_book.cancel_queued_for(session, user.key, source="strategy", source_id=sub.id, now=now,
                                            code="source_changed", reason="Cancelled when you changed its settings.")
                followed = not sub.custom_settings
                sub.settings, sub.custom_settings = full, _custom(spec, full)
                if followed and sub.custom_settings:
                    sub.state = _state_holding(session, sub)
                catchup.forget(session, sub.id)
                changes.append("settings changed" + ("" if spec.own else
                                                     " (custom: the engine decides with them every 5 minutes)"
                                                     if sub.custom_settings else " (back to the defaults)"))
        if loss_limit_pct is not None:
            limit = _loss_limit(level_of(spec, sub.settings), loss_limit_pct)
            if limit != sub.loss_limit_pct:
                sub.loss_limit_pct = limit
                changes.append(f"loss limit {limit:g}%")
        if fee_budget_pct is not None:
            pct, old = feebudget.checked(fee_budget_pct), feebudget.pct_of(session, sub.id)
            if pct != old:
                feebudget.set_pct(session, sub.id, pct)
                changes.append(f"fee budget {pct:g}%")
                trigger = trigger or ("budget" if pct > old else None)
        if allocation_cents is not None and allocation_cents != sub.allocation_cents:
            added = allocation_cents > sub.allocation_cents
            changes.append(_moved_text(allocation_cents - sub.allocation_cents))
            _reallocate(session, sub, allocation_cents)
        if status is not None and status != sub.status:
            if status == "paused":
                sub.status, sub.paused_reason = "paused", "You paused it."
            else:
                sub.status, sub.paused_reason, sub.peak_cents = "active", None, _sleeve_value(session, sub)
                trigger = "subscription"
            changes.append("paused" if status == "paused" else "running again")
        if changes:
            ledger.add_entry(session, user_key=user.key, account_id=sub.account_id, kind="subscription_changed",
                             now=now, title=f"Changed {mixnames.name_of(session, sub)}",
                             detail=_sentence("; ".join(changes)),
                             ref_id=sub.id)
        session.commit()
        if trigger is not None and sub.status == "active":
            catchup.catch_up(session, user.key, now, trigger, sub.id)
        if added:
            _invest_added(session, sub, now)


def add_money(session: Session, user: User, sub: Subscription, cents: int, now: datetime) -> None:
    """An auto top-up (topups.py): `cents` more of free cash, as when the customer adds it. Commits."""
    with accounts.account_lock(sub.account_id):
        session.refresh(sub)
        acc = session.get(Account, sub.account_id, populate_existing=True)
        if sub.status != "active" or acc is None or acc.status != "open":
            session.commit()
            return
        _reallocate(session, sub, sub.allocation_cents + cents)
        ledger.add_entry(session, user_key=user.key, account_id=sub.account_id, kind="subscription_changed", now=now,
                         title=f"Topped up {mixnames.name_of(session, sub)}",
                         detail=f"Auto top-up: {_moved_text(cents)}.", ref_id=sub.id)
        session.commit()
        _invest_added(session, sub, now)


def _moved_text(delta_cents: int) -> str:
    return f"added {_m(delta_cents)}" if delta_cents > 0 else f"took out {_m(-delta_cents)}"


def _invest_added(session: Session, sub: Subscription, now: datetime) -> None:
    """Buys toward the strategy's latest targets with money just added (never sells). A strategy that tracks a
    position (the dip buyer) keeps it as cash for its next buy: it bought on a dip, and this isn't one. Commits."""
    if sub.status != "active" or by_slug(sub.strategy).state_holding is not None:
        return
    buys = {}
    for coin, target in (sub.targets or {}).items():
        quote = get_prices().quote(coin)
        if quote is None or target <= 0:
            continue
        sized = signals.size_to_target(session, sub.account_id, sub.id, coin, target, quote.price)
        if sized is not None and sized[0] == "buy":
            buys[coin] = target
    if buys:
        emit(session, sub, buys, f"You added money: buying toward {mix_text(sub.targets)}.", now, "add")


_ON_WAY = ", counting buys on their way"


def _movable(session: Session, pool: Pool) -> int:
    """The cash that may move out of a pool: on the real book, less what its buys on their way will still spend
    (booked only from their receipts), so the books never show more than the chain."""
    acc = session.get(Account, pool.account_id)
    if acc is None or not accounts.is_real(acc.user_key):
        return pool.cash_cents
    return max(pool.cash_cents - real_swaps.buy_cents(session, pool.account_id, pool.key), 0)


def _sleeve_value(session: Session, sub: Subscription) -> int | None:
    pool = accounts.get_pool(session, sub.account_id, sub.id)
    return accounts.pool_value_cents(session, pool) if pool else None


def _reallocate(session: Session, sub: Subscription, cents: int) -> None:
    if cents < MIN_ALLOCATION_CENTS:
        raise bad_request("too_small", "Put at least $10 into a strategy.")
    free = accounts.free_pool(session, sub.account_id)
    sleeve = accounts.get_pool(session, sub.account_id, sub.id)
    if sleeve is None:
        raise bad_request("not_found", "We couldn't find that strategy's money.")
    delta = cents - sub.allocation_cents
    free_cash, sleeve_cash = _movable(session, free), _movable(session, sleeve)
    if delta > free_cash:
        raise bad_request("not_enough_cash", f"You have {_m(free_cash)} of free cash"
                                             f"{_ON_WAY if free_cash != free.cash_cents else ''}.")
    if -delta > sleeve_cash:
        raise bad_request("not_enough_cash", f"Only {_m(sleeve_cash)} of this strategy's money is cash right "
                                             f"now{_ON_WAY if sleeve_cash != sleeve.cash_cents else ''}, and nothing "
                                             "is sold to free up more.")
    before = _sleeve_value(session, sub)
    if delta > 0:
        accounts.move_cash(session, free, sleeve, delta)
    else:
        accounts.move_cash(session, sleeve, free, -delta)
    # The peak moves in step with the money, so a fall since then still counts toward the loss limit.
    sub.peak_cents = moved_peak(sub.peak_cents, before, _sleeve_value(session, sub))
    sub.allocation_cents = cents


def stop(session: Session, user: User, sub: Subscription, now: datetime) -> None:
    """Moves the sleeve's cash and coins back to the free pool (nothing is sold). Commits."""
    name = mixnames.name_of(session, sub)
    with accounts.account_lock(sub.account_id):
        accounts.close_sleeve(session, sub.account_id, sub.id, now)
        sub.status, sub.stopped_at = "stopped", now
        approvals.cancel_pending(session, user.key, now, "Cancelled when you stopped the strategy.", sub.id)
        catchup.forget(session, sub.id)
        ledger.add_entry(session, user_key=user.key, account_id=sub.account_id, kind="subscription_stopped",
                         now=now, title=f"Stopped {name}", ref_id=sub.id,
                         detail="Its cash and coins moved back to your free pool. Nothing was sold.")
        session.commit()


def check_loss_limits(session: Session, now: datetime) -> None:
    """Job: pauses a subscription whose sleeve fell `lossLimitPct` below its own peak (nothing is sold). Each one is
    valued and changed inside its account lock (no trade between reading the cash and the coins)."""
    prices = get_prices().latest_prices()
    for sub in list(session.scalars(select(Subscription).where(Subscription.status == "active"))):
        with accounts.account_lock(sub.account_id):
            session.refresh(sub)  # the user may have changed it since the job started
            pool = accounts.get_pool(session, sub.account_id, sub.id)
            v = accounts.pool_value_cents(session, pool, prices) if pool and sub.status == "active" else None
            if v is not None:
                _check_loss_limit(session, sub, v, now)
            session.commit()


def _check_loss_limit(session: Session, sub: Subscription, v: int, now: datetime) -> None:
    peak = sub.peak_cents = max(sub.peak_cents or v, v)
    fell = Decimal(peak - v) / peak * 100 if peak > 0 else Decimal(0)
    if fell < Decimal(str(sub.loss_limit_pct)):
        return
    name = mixnames.name_of(session, sub)
    sub.status = "paused"
    sub.paused_reason = (f"Paused: it fell {fell:.1f}% below its peak, past your loss limit of "
                         f"{sub.loss_limit_pct:g}%. Nothing was sold: you still hold its coins, and they keep moving "
                         "with prices.")
    ledger.add_entry(session, user_key=sub.user_key, account_id=sub.account_id, kind="subscription_changed",
                     now=now, title=f"{name} paused: loss limit reached", detail=sub.paused_reason, ref_id=sub.id)
    ledger.add_inbox(session, user_key=sub.user_key, kind="loss_limit", now=now,
                     title=f"{name} paused: loss limit reached",
                     body=f"{sub.paused_reason} Turn it back on in Strategies when you're ready.")


scheduler.register("subscription_loss_limits", 300, check_loss_limits)
