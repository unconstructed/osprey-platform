"""The orders of the Coinbase books, and each Coinbase account against its book: one scheduler job, every 5 seconds.

- One order an account at a time, first accepted first sent. Right before it is sent the trade is checked again under
  the account lock (risk.check: the switch, the kill switch, pause, permission, the caps), sized to the cash or coins
  there, and refused when Coinbase's own quote is more than REAL_MONEY_CRYPTO_MAX_GAP_PCT worse than the price feed's.
- It is a market order, fill at once or cancel, in coins. A buy leaves room for the fee the
  preview gives and a price that moves (ROOM, MOVE), so it doesn't spend more than was asked.
  A sell goes out in legs of at most the trade cap.
- Our row (snaptrade_orders) and the step are committed before the order goes out. When the answer is lost, the order is
  looked for in the account's list; it is never sent again. One that can't be found ends the trade, which isn't
  retried: if it did go through, the account's check books what changed.
- The books move only on what Coinbase says was filled. SnapTrade doesn't say what the fee was, only what it would be
  (the preview; else FEE), so the fill books that, and the account's check puts the few cents of difference right.
- The check (every 5 minutes, off or on, while no order is on its way, and only on a copy SnapTrade read after the last
  one): what came in or left outside Osprey is booked to free money. What free money can't cover is a shortfall:
  automatic trading pauses, no order goes out, and the person is told once.
"""

import logging
import math
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import ROUND_DOWN, Decimal
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from .. import accounts, brokerlinks, ledger, scheduler
from ..broker import FINAL, BrokerError, Order
from ..config import get_settings
from ..models import CoinbaseBook, Fill, Pool, RealSwap, SnapTradeOrder, Transfer, User, iso, new_id
from ..money import MIN_ORDER_CENTS, QTY_SCALE, value_cents_of
from ..prices import get_prices
from ..realcrypto import book, swaps
from ..realcrypto import gate as base
from ..snapbroker import CLOCKS_APART, SnapBroker, _time, dec
from ..snaptrade import SnapTrade, SnapUser
from ..trading import controls, risk
from . import gate

log = logging.getLogger(__name__)
FEE = Decimal("0.009")  # Coinbase's fee for a market order at its first level (julian's account, 2026-12-26)
MOST_FEE = Decimal("0.03")  # a preview that says more is misread
ROOM = Decimal("0.012")  # the least a buy keeps back for the fee and a price that moves
MOVE = Decimal("0.003")  # of that, for the price
STEP = Decimal("0.00000001")  # when Coinbase hasn't said how finely a coin trades
STEP_NAME = "swap"  # real_swaps.step while an order is out
EVERY = timedelta(minutes=5)
QUIET = timedelta(minutes=10)  # after an order, when SnapTrade doesn't say how old its copy is
LATE = timedelta(minutes=10)  # an automatic trade's legs may go on this long past its deadline
LOST_AFTER = timedelta(minutes=3)  # an order in no list by then never got there
STUCK_AFTER = timedelta(minutes=30)
TOLERANCE_CENTS, SMALL_CHANGE_CENTS = 5, 50
FEE_GAP = Decimal("0.015")  # of what was traded: how far off the fees booked may be
HOLD = {"prices_offline": "live prices are offline", "exchange_offline": "Coinbase can't be reached",
        "no_cash": "Coinbase doesn't show the money for it yet"}
SHORT = ("Your Coinbase holds less than Osprey's books, even after taking what left it from your free money. Automatic "
         "trading is paused and no order goes out until it matches again. Nothing was sold.")


@dataclass(frozen=True)
class Place:
    """The person's account at Coinbase."""

    snap: SnapTrade
    user: SnapUser
    account: str


@dataclass(frozen=True)
class Money:
    """What SnapTrade says the account holds: dollars, USDC, coins, and when it read them at Coinbase."""

    usd: Decimal
    usdc: Decimal
    coins: dict[str, Decimal]
    as_of: datetime | None


@dataclass(frozen=True)
class Plan:
    pair: str
    units: Decimal
    price: Decimal


@dataclass(frozen=True)
class Stop:
    """Why an order isn't sent: `hold` tries again until its deadline."""

    code: str
    reason: str
    hold: bool = False


def run(session: Session, now: datetime) -> None:
    active = select(RealSwap.user_key).where(RealSwap.status.in_(swaps.ACTIVE),
                                             RealSwap.user_key.startswith(accounts.COINBASE_PREFIX)).distinct()
    for key in session.scalars(active).all():
        _safely(session, lambda k=key: _orders(session, k, now))  # type: ignore[misc]
    due = select(CoinbaseBook.user_key).where(or_(CoinbaseBook.checked_at.is_(None),
                                                  CoinbaseBook.checked_at <= now - EVERY))
    for key in session.scalars(due).all():
        _safely(session, lambda k=key: check(session, k, now))  # type: ignore[misc]


def _safely(session: Session, do: Callable[[], object]) -> None:
    """One person's trouble never stops the others."""
    try:
        do()
    except BrokerError as e:
        session.rollback()
        log.warning("coinbase: %s", e.status)
    except Exception:
        session.rollback()
        log.exception("coinbase worker failed")


def _place(session: Session, row: CoinbaseBook | None) -> Place | None:
    if row is None or not gate.linked(session, row):
        return None
    found = brokerlinks.reach(session, gate.own_key(row.user_key))
    return None if found is None else Place(*found, row.account_id)


def _money(at: Place) -> Money:
    b, p = at.snap.balances(at.user, at.account), at.snap.positions_page(at.user, at.account)
    cash = {c.get("currency"): dec(c.get("amount")) or Decimal(0) for c in b.get("cash") or []}
    usdc, coins = cash.get("USDC", Decimal(0)), dict[str, Decimal]()
    for x in p.get("results") or []:
        what, units = x.get("instrument") or {}, dec(x.get("units"))
        coin = str(what.get("raw_symbol") or what.get("symbol") or "").split("-")[0].upper()
        if not units or not coin:
            continue
        if coin == gate.CASH:
            usdc = max(usdc, units)  # listed as cash, as a coin, or both
        elif what.get("kind") == "crypto":
            coins[coin] = coins.get(coin, Decimal(0)) + units
    read = [_time((d.get("data_freshness") or {}).get("as_of")) for d in (b, p)]
    known = [t for t in read if t is not None]
    return Money(cash.get("USD", Decimal(0)), usdc, coins, min(known) if len(known) == 2 else None)


# --- sending ---

def _orders(session: Session, user_key: str, now: datetime) -> None:
    q = (select(RealSwap).where(RealSwap.user_key == user_key).order_by(RealSwap.queue_no)
         .execution_options(populate_existing=True))
    for late in session.scalars(q.where(RealSwap.status == swaps.QUEUED, RealSwap.deadline <= now)).all():
        held = f" ({HOLD[late.code]})" if late.code in HOLD else ""
        _end(session, late, late.code if late.code in HOLD else "swap_expired",
             f"It couldn't be sent to Coinbase in time{held}, so nothing was traded.", now, "expired")
    swap = (session.scalars(q.where(RealSwap.status == swaps.WORKING).limit(1)).first()
            or session.scalars(q.where(RealSwap.status == swaps.QUEUED).limit(1)).first())
    if swap is None:
        return
    at = _place(session, gate.row_of(session, user_key))
    if at is None:
        if swap.step is None:
            _end(session, swap, "real_money_off", "Your Coinbase isn't connected, so nothing was traded.", now)
        elif swap.sent_at is not None and now - swap.sent_at >= STUCK_AFTER:
            _end(session, swap, "order_lost", "Your Coinbase was disconnected before Osprey saw what became of this "
                                              "order. Look in Coinbase.", now)
        return
    if swap.step is None:
        _next(session, at, swap, now)
    else:
        _follow(session, at, swap, now)


def _next(session: Session, at: Place, swap: RealSwap, now: datetime) -> None:
    by_hand = swap.approval_id is not None or swap.source == "manual"
    if swap.status == swaps.WORKING and now > swap.deadline + (timedelta(0) if by_hand else LATE):
        return _end(session, swap, "swap_expired", "The rest wasn't sent in time, so nothing more was traded.", now)
    price = get_prices().price(swap.coin, now)
    if price is None:
        return _hold(session, swap, "prices_offline", now)
    try:
        money = _money(at)
        pair = _pair(swap, money)
        quote = at.snap.crypto_quote(at.user, at.account, pair)
        rate = _fee_rate(at, swap, pair, price)
    except BrokerError as e:
        if 400 <= e.status < 500 and e.status not in (408, 425, 429):
            return _end(session, swap, "order_refused", f"Coinbase doesn't trade {swap.coin} for this account right "
                                                        "now, so nothing was traded.", now)
        return _hold(session, swap, "exchange_offline", now)
    with accounts.account_lock(swap.account_id):
        swap = _fresh(session, swap)
        if swap.status not in swaps.ACTIVE or swap.step is not None:
            return
        plan = _plan(session, swap, price, money, pair, quote, rate, now)
        if isinstance(plan, Stop):
            session.commit()
            return (_hold(session, swap, plan.code, now) if plan.hold
                    else _end(session, swap, plan.code, plan.reason, now))
        if get_settings().real_money_crypto_dry_run:
            return _end(session, swap, "dry_run", f"Osprey would {swap.side} {plan.units:f} {swap.coin} in your "
                                                  f"Coinbase at about {book._price(plan.price)}. Dry run: nothing was "
                                                  "sent.", now, "dry_run")
        order_id = new_id()
        session.add(SnapTradeOrder(order_id=order_id, account_id=at.account, brokerage_order_id=None, symbol=swap.coin,
                                   side=swap.side, notional=None, qty=plan.units, sent_at=now))
        swap.status, swap.step, swap.sent_at, swap.updated_at = swaps.WORKING, STEP_NAME, now, now
        swap.code = swap.reason = None
        swap.quote = {"order": order_id, "pair": plan.pair, "units": f"{plan.units:f}", "price": str(plan.price),
                      "fee": str(rate)}
        session.commit()
    body = {"instrument": {"symbol": plan.pair, "type": "CRYPTOCURRENCY_PAIR"}, "side": swap.side.upper(),
            "type": "MARKET", "time_in_force": "IOC", "amount": f"{plan.units:f}"}
    try:
        got = at.snap.place_crypto(at.user, at.account, body) or {}
    except BrokerError as e:
        if 400 <= e.status < 500 and e.status != 408:
            _end(session, swap, "order_refused", f"Coinbase didn't take this order. {e.message}", now)
        return  # else it may have gone through: it is looked for
    if got.get("brokerage_order_id"):
        session.get_one(SnapTradeOrder, order_id).brokerage_order_id = str(got["brokerage_order_id"])
        session.commit()
        _follow(session, at, swap, now)


def _pair(swap: RealSwap, money: Money) -> str:
    """What it trades against: the dollars or the USDC, whichever there is more of."""
    return f"{swap.coin}-{'USDC' if money.usdc >= money.usd else 'USD'}"


def _pot(money: Money, name: str) -> Decimal:
    return money.usdc if name == "USDC" else money.usd


def _plan(session: Session, swap: RealSwap, price: Decimal, money: Money, pair: str,
          quote: dict[str, Any], rate: Decimal, now: datetime) -> Plan | Stop:
    """The trade checked again and sized. Hold the account lock."""
    buying = swap.side == "buy"
    left = swaps.sell_left_e12(swap)
    if buying:
        cents = swaps.buy_left_cents(swap)
    else:  # at most the trade cap, but never a rest worth under $1 left for a leg of its own
        cap = int(Decimal(base.caps_cents()[0]) / 100 / price * QTY_SCALE)
        if value_cents_of(left - cap, price) >= MIN_ORDER_CENTS:
            left = cap
        cents = math.floor(value_cents_of(left, price))
    v = risk.check(session, book.intent_of(swap, cents), now, price, skip_permission=swap.approval_id is not None,
                   real_swap=swap)
    if v.status != "ok":
        return Stop(v.code or "check_failed", v.reason or risk.CHECK_FAILED)
    at = dec(quote.get("ask" if buying else "bid"))
    if at is None or at <= 0:
        return Stop("exchange_offline", "", hold=True)
    gap = (at - price if buying else price - at) / price * 100
    if gap > Decimal(str(get_settings().real_money_crypto_max_gap_pct)):
        return Stop("price_gap", f"Coinbase's price for this order was {gap:.1f}% worse than its last price, so "
                                 "nothing was traded.")
    old = _older(session, swap, money.as_of)
    if buying:
        cents = min(cents, v.usd_cents if v.usd_cents is not None else cents)  # never up
        pot = int(_pot(money, pair.rsplit("-", 1)[1]) * 100)
        if pot < cents:
            if old:  # what the last order brought isn't in SnapTrade's copy yet
                return Stop("no_cash", "", hold=True)
            if swap.source == "manual" or swap.approval_id is not None or pot < MIN_ORDER_CENTS:
                return Stop("no_cash", f"One order can spend your dollars or your USDC at Coinbase, not both, and the "
                                       f"most it can use now is {book._money(pot)}. Nothing was bought.")
            cents = pot
        want = Decimal(cents) / 100 / (at * (1 + max(ROOM, rate + MOVE)))
    else:
        want = Decimal(left) / QTY_SCALE
        there = money.coins.get(swap.coin, Decimal(0))
        if there < want:
            if old:
                return Stop("no_cash", "", hold=True)
            want = there
    units = _whole(swap.coin, want)
    if units <= 0:
        return Stop("too_small", f"It's less than the smallest {swap.coin} order Coinbase takes, so nothing was "
                                 "traded.")
    return Plan(pair, units, at)


def _whole(coin: str, units: Decimal) -> Decimal:
    """Rounded down to what Coinbase takes an order in."""
    step = get_prices().step(coin) or STEP
    return (units / step).to_integral_value(ROUND_DOWN) * step


def _older(session: Session, swap: RealSwap, as_of: datetime | None) -> bool:
    """SnapTrade's copy is from before the account's last order was booked."""
    last = session.scalar(select(func.max(Fill.at)).where(Fill.account_id == swap.account_id))
    return as_of is not None and last is not None and as_of <= last


# --- what became of it ---

def _follow(session: Session, at: Place, swap: RealSwap, now: datetime) -> None:
    since = now - (swap.sent_at or now)
    if since > timedelta(minutes=1) and int(since.total_seconds()) % 30 >= 5:
        return  # after a minute, twice a minute
    row = session.get_one(SnapTradeOrder, str((swap.quote or {})["order"]), populate_existing=True)
    try:
        if row.brokerage_order_id is None:
            got = _find(session, at, row)
            if got is None:
                if since >= LOST_AFTER:
                    _end(session, swap, "order_lost", "Coinbase shows no such order, so nothing was traded as far as "
                                                      "Osprey can see. Look in Coinbase before you try again.", now)
                return
            row.brokerage_order_id = str(got["brokerage_order_id"])
            session.commit()
        else:
            got = at.snap.order(at.user, at.account, row.brokerage_order_id)
    except BrokerError as e:
        log.warning("coinbase: an order can't be read (%s)", e.status)
        got = None
    if got is not None:
        done = SnapBroker._order(row.order_id, row.symbol, "buy" if row.side == "buy" else "sell", None, row.qty, got)
        if done.status in FINAL:
            return _book(session, swap, done, now)
    if since >= STUCK_AFTER and swap.code != "stuck":
        swap.code, swap.reason = "stuck", "Coinbase hasn't said yet what became of this order. Osprey keeps checking."
        gate.alert(session, swap.user_key, kind="real_swap_stuck", now=now, title="An order has no answer yet",
                   body=f"{book.label(swap)}. {swap.reason} Nothing else is sent meanwhile.",
                   dedupe_key=f"coinbase-stuck:{row.order_id}")
        session.commit()


def _find(session: Session, at: Place, row: SnapTradeOrder) -> dict[str, Any] | None:
    """The order whose answer was lost: the same coin, side and size, sent then, and not another of ours. Two that fit
    can't be told apart: BrokerError."""
    ours = set(session.scalars(select(SnapTradeOrder.brokerage_order_id).where(
        SnapTradeOrder.account_id == at.account)))
    fits = []
    for o in at.snap.orders(at.user, at.account, "recent"):
        placed, legs = _time(o.get("time_placed")), o.get("legs") or []
        what = (legs[0].get("instrument") or {}) if len(legs) == 1 else {}
        coin = str(what.get("raw_symbol") or what.get("symbol") or "").split("-")[0].upper()
        if (o.get("brokerage_order_id") in ours or coin != row.symbol or legs[0].get("action") != row.side.upper()
                or (placed is not None and abs(placed - row.sent_at) > CLOCKS_APART)
                or dec(o.get("total_quantity")) not in (row.qty, None)):
            continue
        fits.append(o)
    if len(fits) > 1:
        raise BrokerError(0, "more than one order could be this one")
    return fits[0] if fits else None


def _fee_rate(at: Place, swap: RealSwap, pair: str, price: Decimal) -> Decimal:
    """What Coinbase charges this person for an order like this one, from SnapTrade's preview, read before it is sent;
    FEE when it doesn't say."""
    most = Decimal(base.caps_cents()[0]) / 100 / price
    units = _whole(swap.coin, min(most, Decimal(swaps.buy_left_cents(swap)) / 100 / price if swap.side == "buy"
                                  else Decimal(swaps.sell_left_e12(swap)) / QTY_SCALE))
    if units <= 0:
        return FEE
    try:
        said = at.snap.crypto_preview(at.user, at.account, {
            "instrument": {"symbol": pair, "type": "CRYPTOCURRENCY_PAIR"}, "side": swap.side.upper(),
            "type": "MARKET", "time_in_force": "IOC", "amount": f"{units:f}"}).get("estimated_fee") or {}
    except BrokerError:
        return FEE
    amount = dec(said.get("amount"))
    if amount is None or said.get("currency") not in ("USD", "USDC"):
        return FEE
    rate = amount / (units * price)
    return rate if 0 <= rate <= MOST_FEE else FEE


def _book(session: Session, swap: RealSwap, done: Order, now: datetime) -> None:
    """An order is over: what it filled is booked, and the trade is done or goes on to its next leg."""
    price = done.filled_avg_price
    rate = Decimal((swap.quote or {}).get("fee") or FEE)
    with accounts.account_lock(swap.account_id):
        swap = _fresh(session, swap)
        if swap.status != swaps.WORKING or swap.step is None:
            return
        if not done.filled_qty or not price:
            session.commit()
            return _end(session, swap, "swap_failed", "Coinbase didn't fill this order, so nothing was traded.", now)
        q = done.filled_qty * QTY_SCALE
        value = done.filled_qty * price * 100
        fee = math.ceil(value * rate)
        pool = accounts.get_pool(session, swap.account_id, swap.pool_key) or accounts.free_pool(session,
                                                                                               swap.account_id)
        held = accounts.holdings(session, pool.id).get(swap.coin, 0)
        if swap.side == "buy":  # rounded so the books never show more than the account
            usd_cents, qty_e12 = math.ceil(value) + fee, math.floor(q)
            left = held + qty_e12
        else:
            usd_cents, qty_e12 = math.floor(value), math.ceil(q)
            left = max(held - qty_e12, 0)
        fee = min(fee, usd_cents)
        book.book_fill(session, swap, qty_e12=qty_e12, usd_cents=usd_cents, fee_cents=fee, left_e12=left,
                       fees=f"about {book._money(fee)} in Coinbase's fees", where="In your Coinbase.", now=now)
        swap.step, swap.quote, swap.updated_at = None, None, now
        rest = min(swaps.sell_left_e12(swap), left)
        if rest and _whole(swap.coin, Decimal(rest) / QTY_SCALE) > 0 and value_cents_of(rest, price) >= MIN_ORDER_CENTS:
            swap.leg += 1
        else:
            book.confirm(session, swap, now)
        session.commit()


# --- waiting and ending ---

def _hold(session: Session, swap: RealSwap, code: str, now: datetime) -> None:
    with accounts.account_lock(swap.account_id):
        swap = _fresh(session, swap)
        if swap.status in swaps.ACTIVE and swap.step is None and swap.code != code:
            swap.code, swap.updated_at = code, now
        session.commit()


def _end(session: Session, swap: RealSwap, code: str, reason: str, now: datetime, status: str = "") -> None:
    with accounts.account_lock(swap.account_id):
        swap = _fresh(session, swap)
        if swap.status in swaps.ACTIVE:
            book.finish(session, swap, status or ("cancelled" if code == "real_money_off" else "failed"), code, reason,
                        now)
            if code == "order_lost":  # it may have gone through: nothing automatic trades until they have looked
                user = session.get(User, swap.user_key)
                if user is not None and not user.paused:
                    controls.pause_everything(session, user, now, code, detail=reason)
                gate.alert(session, swap.user_key, kind="real_swap_stuck", now=now,
                           title="Look at an order in Coinbase", body=f"{book.label(swap)}. {reason}",
                           dedupe_key=f"coinbase-lost:{swap.id}:{swap.leg}")
        session.commit()


def _fresh(session: Session, swap: RealSwap) -> RealSwap:
    return session.get_one(RealSwap, swap.id, populate_existing=True)


# --- the account against the books ---

def check(session: Session, user_key: str, now: datetime) -> str | None:
    """Books what changed in the account outside Osprey. Returns ok, drift or short; None when it couldn't be told now
    (an order is on its way, or SnapTrade's copy is older than the last one)."""
    row = gate.row_of(session, user_key)
    at = _place(session, row)
    if row is None or at is None or _busy(session, user_key):
        return None
    row.checked_at = now
    session.commit()
    money = _money(at)
    acc = accounts.current_account(session, user_key, now)
    with accounts.account_lock(acc.id):
        row = session.get_one(CoinbaseBook, user_key, populate_existing=True)
        last = session.scalar(select(func.max(RealSwap.done_at)).where(RealSwap.user_key == user_key))
        old = last is not None and (money.as_of <= last if money.as_of is not None else last > now - QUIET)
        if old or _busy(session, user_key):
            session.commit()
            return None
        was, gaps = row.reconcile_status, _compare(session, acc.id, user_key, money, row.reconciled_at, now)
        short = [c for c, gap in gaps.items() if gap is not None and gap < 0]
        row.reconcile_status = "short" if short else "drift" if gaps else "ok"
        row.reconciled_at, row.diff = now, {c: {"usd": gap} for c, gap in gaps.items()}
        if short and was != "short":
            _short(session, user_key, short, now)
        session.commit()
        return row.reconcile_status


def _busy(session: Session, user_key: str) -> bool:
    return session.scalars(select(RealSwap.id).where(RealSwap.user_key == user_key,
                                                     RealSwap.status.in_(swaps.ACTIVE)).limit(1)).first() is not None


def _compare(session: Session, account_id: str, user_key: str, money: Money, since: datetime | None,
             now: datetime) -> dict[str, float | None]:
    """Each coin and the cash against every pool together; what differs is booked. Returns what can't be: the dollars
    missing, or None for a coin with no price now. Hold the account lock."""
    pools, out = accounts.open_pools(session, account_id), dict[str, float | None]()
    free = accounts.free_pool(session, account_id)
    held: dict[str, int] = {}
    for p in pools:
        for coin, q in accounts.holdings(session, p.id).items():
            held[coin] = held.get(coin, 0) + q
    for coin in sorted(held.keys() | money.coins.keys()):
        gap = int(money.coins.get(coin, Decimal(0)) * QTY_SCALE) - held.get(coin, 0)
        price = get_prices().price(coin, now)
        if gap and price is None:
            out[coin] = None
        elif gap and price is not None and (cents := int(value_cents_of(abs(gap), price))) >= TOLERANCE_CENTS:
            mine = accounts.holdings(session, free.id).get(coin, 0)
            moved = max(gap, -mine)
            if moved:
                accounts.set_holding(session, free.id, coin, mine + moved)
                worth = int(value_cents_of(abs(moved), price))
                _moved(session, account_id, user_key, moved > 0, f"{Decimal(abs(moved)) / QTY_SCALE:.8f}".rstrip(
                    "0").rstrip(".") + f" {coin}", worth, now)
                cents -= worth
            if gap < moved and cents >= TOLERANCE_CENTS:
                out[coin] = -cents / 100
    gap = int((money.usd + money.usdc) * 100) - sum(p.cash_cents for p in pools)
    traded = session.scalar(select(func.coalesce(func.sum(Fill.usd_cents), 0)).where(
        Fill.account_id == account_id, *([Fill.at > since] if since is not None else []))) or 0
    if gap and abs(gap) <= max(SMALL_CHANGE_CENTS if traded else 0, int(traded * FEE_GAP)):
        gap -= _fees(session, account_id, user_key, pools, free, gap, now)
    if abs(gap) >= TOLERANCE_CENTS:
        moved = max(gap, -free.cash_cents)
        if moved:
            free.cash_cents += moved
            _moved(session, account_id, user_key, moved > 0, book._money(abs(moved)), abs(moved), now)
        if gap < moved:
            out[gate.CASH] = (gap - moved) / 100
    session.flush()
    return out


def _fees(session: Session, account_id: str, user_key: str, pools: list[Pool], free: Pool, gap: int,
          now: datetime) -> int:
    """Coinbase's fees were a little less than booked (back to free cash) or more (from the pool with the most cash).
    Returns the cents booked."""
    pool = free if gap > 0 else max(pools, key=lambda p: p.cash_cents)
    moved = max(gap, -pool.cash_cents)
    if moved:
        pool.cash_cents += moved
        ledger.add_entry(session, user_key=user_key, account_id=account_id, kind="real_money", now=now,
                         title="Coinbase's fees, put right", amount_cents=abs(moved),
                         detail=f"They came to {book._money(abs(moved))} {'less' if moved > 0 else 'more'} than Osprey "
                                f"had noted. It's {'back in' if moved > 0 else 'out of'} your cash.")
    return moved


def _moved(session: Session, account_id: str, user_key: str, came_in: bool, what: str, cents: int,
           now: datetime) -> None:
    t = Transfer(user_key=user_key, account_id=account_id, kind="deposit" if came_in else "withdrawal",
                 usd_cents=cents, status="completed", created_at=now, completes_at=now, completed_at=now)
    session.add(t)
    session.flush()
    ledger.add_entry(session, user_key=user_key, account_id=account_id, now=now, ref_id=t.id, amount_cents=cents,
                     kind="chain_in" if came_in else "chain_out",
                     title="Found in your Coinbase" if came_in else "Left your Coinbase",
                     detail=f"{what}, worth {book._money(cents)} now. " + (
                         "It's in your free money here. Osprey doesn't know what a coin you already had cost."
                         if came_in else "It was moved, spent or sold outside Osprey."))
    accounts.snapshot(session, account_id, now)


def _short(session: Session, user_key: str, coins: list[str], now: datetime) -> None:
    user = session.get(User, user_key)
    if user is not None and not user.paused:
        controls.pause_everything(session, user, now, "wallet_short", detail=SHORT)
    gate.alert(session, user_key, kind="real_wallet_short", now=now, body=f"{', '.join(coins)}: {SHORT}",
               title="Your Coinbase holds less than Osprey's books", dedupe_key=f"coinbase-short:{user_key}:{iso(now)}")


scheduler.register("coinbase", 5, run)
