"""Risk checks (spec section 6.2), in order: platform, strategy and risk level, user, wallet permission (Auto only), and
last a sleeve's fee budget (so it holds a buy back only when nothing else stops it).

check() fails closed: an error inside any check blocks the trade with a generic message (the error is logged).
"""

import logging
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Literal

from osprey_strategies import by_slug
from sqlalchemy.orm import Session

from .. import accounts, risklevels
from ..models import Account, Permission, RecurringBuy, Rule, Subscription, User, kill_switch_on, strategy_halted
from ..money import FEE_RATE, MIN_ORDER_CENTS, qty_dec
from ..prices import get_prices
from . import feebudget
from .execute import traded_today_cents
from .intent import TradeIntent

log = logging.getLogger(__name__)
CHECK_FAILED = "Something went wrong while checking this trade, so nothing was traded."
PERMISSION_HOW = "Turn it on in Account, under Auto-trading permission."
PAUSED = {"user": "Trading is paused (you paused everything), so this automatic trade wasn't made.",
          "daily_loss_limit": "Trading is paused because your daily loss limit was reached.",
          "weekly_loss_limit": "Trading is paused because your weekly loss limit was reached."}


@dataclass(frozen=True)
class Verdict:
    status: Literal["ok", "blocked", "dropped"]
    reason: str | None = None  # plain English for the customer
    code: str | None = None
    usd_cents: int | None = None  # a buy cut down to fit the level's limits (None = unchanged)
    note: str | None = None  # why it was cut, one plain-English sentence for the trade's why line
    inbox_key: str | None = None  # a block that repeats tells the customer once per key (the fee budget's week)


class Stop(Exception):
    def __init__(self, status: Literal["blocked", "dropped"], code: str, reason: str, key: str | None = None) -> None:
        super().__init__(reason)
        self.status, self.code, self.reason, self.key = status, code, reason, key


def check(session: Session, intent: TradeIntent, now: datetime, price: Decimal,
          skip_permission: bool = False, waiting_cash: bool = False) -> Verdict:
    """Runs every layer at `price`. skip_permission=True when the user approves the trade themselves. waiting_cash=True
    when a strategy's trade is asked for (Approve each trade): a buy may count on the cash of the pot's sells still
    waiting for an OK; it is checked again on the cash there is when approved."""
    try:
        cents, note = _check(session, intent, now, price, skip_permission, waiting_cash)
    except Stop as s:
        return Verdict(s.status, s.reason, s.code, inbox_key=s.key)
    except Exception:  # fail closed
        log.exception("risk check failed")
        return Verdict("blocked", CHECK_FAILED, "check_failed")
    cut = cents != intent.usd_cents
    return Verdict("ok", usd_cents=cents if cut else None, note=note if cut else None)


def _check(session: Session, intent: TradeIntent, now: datetime, price: Decimal,
           skip_permission: bool, waiting_cash: bool) -> tuple[int, str | None]:
    acc = session.get(Account, intent.account_id)
    user = session.get(User, acc.user_key, populate_existing=True) if acc else None  # fresh: jobs run long
    if acc is None or user is None:
        raise LookupError(f"no account or user for {intent.account_id}")
    cents, note = intent.usd_cents, None

    # Platform: kill switch, then the slippage drop for signal trades (the router already refused stale prices).
    if kill_switch_on(session):
        raise Stop("blocked", "kill_switch", "Trading is on hold for everyone while we check something. "
                                             "Nothing was traded.")
    if intent.signal_id and intent.price_at_decision:
        moved = abs(price - intent.price_at_decision) / intent.price_at_decision * 100
        if moved > Decimal(str(user.slippage_pct)):
            raise Stop("dropped", "price_moved", f"The price moved too far ({moved:.1f}%, your limit is "
                                                 f"{user.slippage_pct:g}%), so this trade was skipped.")

    # Strategy and risk level.
    sub = None
    if intent.pool != "free":
        sub = session.get(Subscription, intent.pool, populate_existing=True)
        if sub is None or sub.status == "stopped":
            raise Stop("blocked", "subscription_stopped", "This strategy has been stopped.")
        if strategy_halted(session, sub.strategy):
            raise Stop("blocked", "strategy_halted", "This strategy is on hold for everyone while we check it.")
    level = _level_for(sub)
    if level is not None and intent.side == "buy":  # sells always pass this layer
        cents, note = _fit_level(session, intent, cents, price, level, waiting_cash)

    # User: pause, the subscription, rule or recurring buy's own pause, personal limits if set (hand trades too).
    if user.paused and intent.source != "manual":
        raise Stop("blocked", "paused", PAUSED.get(user.pause_reason or "user", PAUSED["user"]))
    if sub is not None and sub.status != "active":
        raise Stop("blocked", "subscription_paused", "This strategy is paused.")
    sid = intent.source_id
    row = (session.get(Rule, sid, populate_existing=True) if intent.source == "rule" and sid else
           session.get(RecurringBuy, sid, populate_existing=True) if intent.source == "recurring" and sid else None)
    if row is not None and row.status != "active":
        what = "rule" if intent.source == "rule" else "recurring buy"
        raise Stop("blocked", f"{intent.source}_paused", f"This {what} is paused.")
    if user.max_per_trade_cents is not None and cents > user.max_per_trade_cents:  # None: no limit
        raise Stop("blocked", "over_trade_limit", f"This trade is over your limit of {_m(user.max_per_trade_cents)} "
                                                  "per trade.")
    if user.max_per_day_cents is not None:
        today = traded_today_cents(session, user.key, now)
        if today + cents > user.max_per_day_cents:
            raise Stop("blocked", "over_day_limit", f"This trade would go past your limit of "
                                                    f"{_m(user.max_per_day_cents)} a day ({_m(today)} traded today).")

    # Wallet permission (Auto only).
    if intent.mode == "auto" and not skip_permission:
        p = session.get(Permission, user.key, populate_existing=True)
        if p is None or p.status != "active" or p.expires_at is None or p.expires_at <= now:
            raise Stop("blocked", "no_permission", f"Auto-trade needs the auto-trading permission. {PERMISSION_HOW}")
        if intent.side == "buy" and intent.coin not in p.allowed_coins:  # sells back to cash pass (stop-losses)
            raise Stop("blocked", "permission_coin", f"Your auto-trading permission doesn't cover {intent.coin}. "
                                                     "Turn it on again in Account to include it.")
        if p.max_per_trade_cents is not None and cents > p.max_per_trade_cents:  # None: no cap
            raise Stop("blocked", "permission_trade_cap", "This trade is over your auto-trading permission's cap "
                                                          f"of {_m(p.max_per_trade_cents)} per trade.")
        if (p.max_per_day_cents is not None
                and traded_today_cents(session, user.key, now, mode="auto") + cents > p.max_per_day_cents):
            raise Stop("blocked", "permission_day_cap", "This trade would go past your auto-trading permission's "
                                                        f"cap of {_m(p.max_per_day_cents)} a day.")

    # Fee budget, last: it only defers a buy. Sells pass; so does a buy the customer approves.
    if sub is not None and intent.side == "buy" and not skip_permission:
        _fee_budget(session, intent, sub, now, price)
    return cents, note


def _fee_budget(session: Session, intent: TradeIntent, sub: Subscription, now: datetime, price: Decimal) -> None:
    """Once its fees in the last 30 days reach its fee budget, a strategy buys at most once a week (trading/
    feebudget.py). An approval the customer gives passes: the budget already decided whether to ask."""
    pool = accounts.get_pool(session, intent.account_id, intent.pool)
    if pool is None:
        return  # _fit_level says so
    value = accounts.pool_value_cents(session, pool, get_prices().latest_prices() | {intent.coin: price})
    b = feebudget.status(session, sub, pool.id, value, now)
    wait = b.next_buy_at(now)
    if wait is None or not b.blocks(now):
        return
    raise Stop("blocked", "fee_budget",
               f"{by_slug(sub.strategy).spec.name} has used up its fee budget: {_m(b.fees_cents)} in fees in the last "
               f"30 days, and its budget is {_m(b.budget_cents)} ({b.pct:g}% of its money). Until its fees are back "
               f"under budget it buys at most once a week, so this buy waits until {feebudget.when(wait)}.",
               key=f"fee_budget:{sub.id}:{wait.isoformat()}")


def _level_for(sub: Subscription | None) -> str | None:
    """Whose limits apply: the strategy's level in a sleeve (your own mix's from its mix). The free pool (hand
    trades, rules, recurring buys) may use any coin in COINS: customers have no risk level (owner, 2026-12-05)."""
    if sub is not None:
        # A stored mix always fits a level (checked when set); "explorer" only guards against a future change
        return risklevels.strategy_level(by_slug(sub.strategy).spec, sub.settings) or "explorer"
    return None


def _fit_level(session: Session, intent: TradeIntent, cents: int, price: Decimal,
               level_id: str, waiting_cash: bool = False) -> tuple[int, str | None]:
    """The coin must be in the level; after the buy the coin is at most maxCoinPct of the pool and cash at least
    minCashPct. A buy is cut down to fit (with a note saying by how much and why), or blocked under 1 USD."""
    lv = risklevels.get_level(level_id)
    if intent.coin not in lv["coins"]:
        raise Stop("blocked", "coin_not_allowed", f"{intent.coin} isn't part of the {lv['name']} risk level, "
                                                  "so it wasn't bought.")
    pool = accounts.get_pool(session, intent.account_id, intent.pool)
    if pool is None:
        raise Stop("blocked", "no_pool", "This money pot is closed.")
    value = accounts.pool_value_cents(session, pool, get_prices().latest_prices() | {intent.coin: price})
    if value is None:
        raise LookupError("a held coin has no price")
    held = qty_dec(accounts.holdings(session, pool.id).get(intent.coin, 0)) * price * 100
    m, c, f = Decimal(lv["maxCoinPct"]) / 100, Decimal(lv["minCashPct"]) / 100, FEE_RATE
    # coin after = held + (1 - f) u <= m (value - f u);  cash after = cash - u >= c (value - f u)
    coin_room = (m * value - held) / (1 - f + f * m)
    cash = pool.cash_cents
    if waiting_cash:
        cash += accounts.waiting_cash_cents(session, intent.account_id, intent.pool)
    cash_room = (cash - c * value) / (1 - f * c)
    room = min(coin_room, cash_room)
    fit = min(cents, int(room)) if room > 0 else 0
    if fit < MIN_ORDER_CENTS:
        raise Stop("blocked", "level_limit", f"This buy would go past the {lv['name']} level's limits (at most "
                                             f"{lv['maxCoinPct']}% in one coin, at least {lv['minCashPct']}% cash), "
                                             "so it wasn't made.")
    if fit == cents:
        return fit, None
    rule = (f"keep at least {lv['minCashPct']}% cash" if cash_room <= coin_room
            else f"keep {intent.coin} at most {lv['maxCoinPct']}% of this money")
    return fit, f"Cut from {_m(cents)} to {_m(fit)} to {rule} (the {lv['name']} level's limit)."


def _m(cents: int) -> str:
    return f"${cents / 100:,.2f}"
