"""Risk checks (spec section 6.2), in order: platform, strategy and risk level, user, wallet permission (Auto only), and
last a sleeve's fee budget (so it holds a buy back only when nothing else stops it).

On the owner's real book (realcrypto/), the real-money layer comes right after the kill switch: crypto on, a real
coin, the wallet, Osprey's caps (a buy at most REAL_MONEY_CRYPTO_MAX_TRADE_USD; coins held at today's price plus buys
on their way at most _MAX_TOTAL_USD; traded today plus swaps on their way at most _MAX_DAY_USD), and cash and coins
net of the swaps on their way (booked only from their receipts), and buys in any 24 hours (the USDC Osprey's key
approved, as Privy's policy counts it, plus buys on their way) at most _MAX_DAY_USD. A hand buy over a cap is refused;
an automatic one is cut, with a note. Sells are never stopped by the caps, nor by the Auto-trade permission's caps
(they go out in legs within the policy), and a sell already under way finishes through a loss limit's pause. The
worker runs check() again right before each signing (`real_swap`: that swap's own commitment left out, and a cap
refuses rather than cuts).

check() fails closed: an error inside any check blocks the trade with a generic message (the error is logged).
"""

import logging
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Literal

from osprey_strategies import by_slug
from sqlalchemy.orm import Session

from .. import accounts, mixnames, risklevels
from ..config import get_settings
from ..models import (
    Account,
    Permission,
    RealSwap,
    RealWallet,
    RecurringBuy,
    Rule,
    Subscription,
    User,
    kill_switch_on,
    strategy_halted,
)
from ..money import FEE_RATE, MIN_ORDER_CENTS, qty_dec, value_cents, value_cents_of
from ..prices import get_prices
from ..realcrypto import book as real_book
from ..realcrypto import coins as real_coins
from ..realcrypto import gate as real_gate
from ..realcrypto import swaps as real_swaps
from . import feebudget
from .execute import traded_today_cents
from .intent import TradeIntent

log = logging.getLogger(__name__)
CHECK_FAILED = "Something went wrong while checking this trade, so nothing was traded."
PERMISSION_HOW = "Turn it on in Account, under Auto-trading permission."
PAUSED = {"user": "Trading is paused (you paused everything), so this automatic trade wasn't made.",
          "daily_loss_limit": "Trading is paused because your daily loss limit was reached.",
          "weekly_loss_limit": "Trading is paused because your weekly loss limit was reached.",
          "monthly_loss_limit": "Trading is paused because your monthly loss limit was reached.",
          "wallet_short": "Trading is paused because your wallet on Base holds less than Osprey's books."}
LOSS_PAUSES = ("daily_loss_limit", "weekly_loss_limit", "monthly_loss_limit")
DAY_WINDOW = timedelta(hours=24)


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
          skip_permission: bool = False, waiting_cash: bool = False, real_swap: RealSwap | None = None) -> Verdict:
    """Runs every layer at `price`. skip_permission=True when the user approves the trade themselves. waiting_cash=True
    when a strategy's trade is asked for (Approve each trade): a buy may count on the cash of the pot's sells still
    waiting for an OK; it is checked again on the cash there is when approved. `real_swap`: the real book's worker
    checks that swap again before it signs (see the module's note)."""
    try:
        cents, note = _check(session, intent, now, price, skip_permission, waiting_cash, real_swap)
    except Stop as s:
        return Verdict(s.status, s.reason, s.code, inbox_key=s.key)
    except Exception:  # fail closed
        log.exception("risk check failed")
        return Verdict("blocked", CHECK_FAILED, "check_failed")
    cut = cents != intent.usd_cents
    return Verdict("ok", usd_cents=cents if cut else None, note=note if cut else None)


def _check(session: Session, intent: TradeIntent, now: datetime, price: Decimal,
           skip_permission: bool, waiting_cash: bool, real_swap: RealSwap | None = None) -> tuple[int, str | None]:
    acc = session.get(Account, intent.account_id)
    user = session.get(User, acc.user_key, populate_existing=True) if acc else None  # fresh: jobs run long
    if acc is None or user is None:
        raise LookupError(f"no account or user for {intent.account_id}")
    cents, note = intent.usd_cents, None
    real = accounts.is_real(user.key)
    exclude = real_swap.id if real_swap is not None else None

    # Platform: kill switch, then the slippage drop for signal trades (the router already refused stale prices).
    if kill_switch_on(session):
        raise Stop("blocked", "kill_switch", "Trading is on hold for everyone while we check something. "
                                             "Nothing was traded.")
    if real:  # the owner's real book: real money for crypto's own layer
        cents, note = _real(session, intent, now, price, user, waiting_cash, real_swap)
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
        held_back = real_swaps.buy_cents(session, acc.id, intent.pool, exclude) if real else 0
        fit, why = _fit_level(session, intent, cents, price, level, waiting_cash, held_back)
        cents, note = fit, why or note

    # User: pause, the subscription, rule or recurring buy's own pause, personal limits if set (hand trades too).
    # The real book's sell already under way (a leg signed) finishes through a loss limit's pause: a stop-loss
    # sells everything (the owner's own pause, the switch and the kill switch still stop it).
    finishing = (real_swap is not None and real_swap.side == "sell" and real_swap.status == real_swaps.WORKING
                 and user.pause_reason in LOSS_PAUSES)
    if user.paused and intent.source != "manual" and not finishing:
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
    on_the_way = (real_swaps.active_value_cents(session, acc.id, get_prices().latest_prices(), exclude)
                  if real else 0)  # the real book's swaps not booked yet
    if user.max_per_day_cents is not None:
        today = traded_today_cents(session, user.key, now) + on_the_way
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
        if real and intent.side == "sell":
            pass  # the real book: a sell is never stopped by caps (it goes out in legs within the Privy policy)
        elif p.max_per_trade_cents is not None and cents > p.max_per_trade_cents:  # None: no cap
            raise Stop("blocked", "permission_trade_cap", "This trade is over your auto-trading permission's cap "
                                                          f"of {_m(p.max_per_trade_cents)} per trade.")
        elif (p.max_per_day_cents is not None
                and traded_today_cents(session, user.key, now, mode="auto") + on_the_way + cents
                > p.max_per_day_cents):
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
               f"{mixnames.name_of(session, sub)} has used up its fee budget: {_m(b.fees_cents)} in fees in the last "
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
               level_id: str, waiting_cash: bool = False, held_back: int = 0) -> tuple[int, str | None]:
    """The coin must be in the level; after the buy the coin is at most maxCoinPct of the pool and cash at least
    minCashPct. A buy is cut down to fit (with a note saying by how much and why), or blocked under 1 USD.
    `held_back`: cash the pool's real buys on their way will spend."""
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
    cash = pool.cash_cents - held_back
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


def _real(session: Session, intent: TradeIntent, now: datetime, price: Decimal, user: User, waiting_cash: bool,
          swap: RealSwap | None) -> tuple[int, str | None]:
    """The real book's own layer (see the module's note). Returns the dollars to trade (a buy may be cut) and a note."""
    cents, note = intent.usd_cents, None
    if not real_gate.crypto_on(session, user.key):
        raise Stop("blocked", "real_money_off", "Real money for crypto is off, so nothing was swapped.")
    if intent.source == "dev":
        raise Stop("blocked", "not_on_real_money", "This can't be done with real money, so nothing was swapped.")
    if not real_coins.is_tradable(intent.coin):  # a sell too: Osprey's Privy policy lists only the coins traded
        fix = (f" To sell it, add {intent.coin} back to REAL_MONEY_CRYPTO_COINS and make a new Privy policy."
               if intent.side == "sell" else "")
        raise Stop("blocked", "coin_not_real", f"{intent.coin} isn't one of the coins traded with real money, so "
                                                f"nothing was swapped.{fix}")
    wallet = session.get(RealWallet, user.key, populate_existing=True)
    if wallet is None or not wallet.wallet_id or not wallet.address:
        raise Stop("blocked", "no_wallet", "Your wallet on Base wasn't found, so nothing was swapped.")
    if wallet.reconcile_status == "short":
        raise Stop("blocked", "wallet_short", "Your wallet on Base holds less than Osprey's books, so nothing was "
                                              "swapped.")
    min_gas = Decimal(str(get_settings().real_money_crypto_min_gas_eth)) * 10**18
    if wallet.eth_wei is not None and Decimal(wallet.eth_wei) < min_gas:
        raise Stop("blocked", "gas_low", "Your wallet has too little ETH for network fees, so nothing was swapped.")
    if swap is None and cents < MIN_ORDER_CENTS:
        raise Stop("blocked", "too_small", "The smallest swap is $1.")
    pool = accounts.get_pool(session, intent.account_id, intent.pool)
    if pool is None:
        raise Stop("blocked", "no_pool", "This money pot is closed.")
    exclude = swap.id if swap is not None else None
    if intent.side == "sell":  # never stopped by the caps: a stop-loss sells everything
        held = accounts.holdings(session, pool.id).get(intent.coin, 0)
        free = held - real_swaps.sell_qty_e12(session, intent.account_id, intent.pool, intent.coin, exclude)
        if value_cents_of(max(free, 0), price) + 1 < cents:
            raise Stop("blocked", "not_enough_coin", f"Not enough {intent.coin} (counting sells on their way), so "
                                                     "nothing was swapped.")
        return cents, None
    strict = intent.source == "manual" or swap is not None  # refused, never cut: by hand, or checked again to send
    trade, total, day = real_gate.caps_cents()
    prices = get_prices().latest_prices() | {intent.coin: price}
    coins_value = value_cents(0, _account_coins(session, intent.account_id), prices)
    if coins_value is None:
        raise LookupError("a held coin has no price")
    in_coins = coins_value + real_swaps.buy_cents(session, intent.account_id, exclude=exclude)
    traded = (traded_today_cents(session, user.key, now)
              + real_swaps.active_value_cents(session, intent.account_id, prices, exclude))
    caps = [("real_trade_cap", trade, f"A real-money buy is at most {_m(trade)}"),
            ("real_total_cap", total - in_coins, f"Real money holds at most {_m(total)} in coins (with buys on their "
                                                 f"way; {_m(max(total - in_coins, 0))} left)"),
            ("real_day_cap", day - traded, f"Real money trades at most {_m(day)} a day ({_m(traded)} so far, with "
                                           "swaps on their way)")]
    if swap is None:  # buys in any 24 hours, as Privy's policy counts them (the worker counts again to sign)
        cash_token = real_coins.by_coin(real_coins.CASH)
        assert cash_token is not None
        bought = real_book.cents_of_usdc(real_swaps.approved_units(
            session, user.key, cash_token.address.lower(), now - DAY_WINDOW), up=True)
        bought += real_swaps.buy_cents(session, intent.account_id)
        caps.append(("real_day_cap", day - bought, f"Real money buys at most {_m(day)} in any 24 hours "
                                                   f"({_m(bought)} so far, with buys on their way)"))
    for code, room, what in caps:
        if cents <= room:
            continue
        if strict or room < MIN_ORDER_CENTS:
            raise Stop("blocked", code, f"{what}, so nothing was bought.")
        cents, note = room, f"Cut from {_m(intent.usd_cents)} to {_m(room)}: {what[:1].lower()}{what[1:]}."
    cash = pool.cash_cents - real_swaps.buy_cents(session, intent.account_id, intent.pool, exclude)
    if waiting_cash:
        cash += accounts.waiting_cash_cents(session, intent.account_id, intent.pool)
    if cents > cash:
        if (intent.source == "manual" and swap is None) or cash < MIN_ORDER_CENTS:
            raise Stop("blocked", "not_enough_cash", "Not enough cash (counting buys on their way), so nothing was "
                                                     "bought.")
        cents, note = cash, f"Cut from {_m(intent.usd_cents)} to {_m(cash)}: the cash there is."
    return cents, note


def _account_coins(session: Session, account_id: str) -> dict[str, int]:
    """Every coin the account holds, all its pools together."""
    out: dict[str, int] = {}
    for pool in accounts.open_pools(session, account_id):
        for coin, q in accounts.holdings(session, pool.id).items():
            out[coin] = out.get(coin, 0) + q
    return out


def _m(cents: int) -> str:
    return f"${cents / 100:,.2f}"
