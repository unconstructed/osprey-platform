"""Stock mixes (docs/stocks-plan.md sections 5 and 6): the five Osprey mixes and Your own stock mix, on Alpaca paper.

The engine decides (engine-stocks, inside Nautilus, with osprey_strategies.stock_mix.decide); the API keeps each run,
hands the engine its work list at most once a session, and trades the run's book to the targets it sends back: as
one rebalance the customer approves (Approve each trade) or that is placed at once (Auto-trade). Sells go first;
buys follow once every sell is final, sized to the cash there really is, so a paper account never borrows.

A run's book (cash and shares) is never stored: it comes from the fills of its own orders (StockMixOrder) and its
trims (`adjust`), so the broker's records win and several runs and Demo customers can share one paper account. A hand
order spends only the account's free cash and sells only its free shares (stocks.place). Everything that checks and
spends one account's cash or shares holds its lock (stocks.lock_key) until it commits.

Stock rules (stockrules.py) are runs too, with `mix` "rule:<template>": the books, free cash, the lock, pauses and
stops here cover them. A rule that buys keeps a book like a mix; Take profit and Trailing stop (SELLS_YOURS) keep none:
they sell only your own free shares. A rule is on the same work list (kind "rule", with its facts); its decision comes
back with actions instead of targets, and becomes one rebalance (a trade, in the customer's words) whose legs keep
their label and why and are sized when sent, never planned again.

PLACEHOLDERS (data, never wording in the app): the trading window, from 10:00 New York time (about 30 minutes after
the open) until 15 minutes before the close, while the market is open (Alpaca's clock knows holidays and early
closes); the $100 minimum; one run per Osprey mix.
"""

import hashlib
import json
import logging
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from decimal import ROUND_DOWN, ROUND_UP, Decimal
from typing import TYPE_CHECKING, Any

from osprey_strategies import stock_mix as sm
from osprey_strategies import stock_rules as sr
from sqlalchemy import func, select
from sqlalchemy.orm import Session, object_session
from sqlalchemy.sql import Select

from . import accounts, ledger, mixnames, realmoney, scheduler, stocklevels, stocks
from .broker import BrokerError, StockQuote
from .db import new_id
from .errors import ApiError, bad_request, not_found
from .models import (
    Permission,
    StockMixOrder,
    StockOrder,
    StockRebalance,
    StockSubscription,
    StockTest,
    User,
    halted_strategies,
    iso,
    kill_switch_on,
    strategy_halted,
)
from .money import MIN_ORDER_CENTS, moved_peak, to_cents, usd
from .stocks import NEW_YORK, OWNER_NAME, cache_key, get_stocks, lock_key

if TYPE_CHECKING:
    from .trading.decisions import DecisionIn

log = logging.getLogger(__name__)

ENGINE_SLUG = "stock-mix"  # the work list's name for engine-stocks (GET /internal/strategies/stock-mix/work)
OWN = sm.OWN_SLUG
OWN_NAME = "Your own stock mix"
MIN_ALLOCATION_CENTS = 10_000  # placeholder: $100
WINDOW_START = time(10, 0)  # New York (placeholder)
WINDOW_END_BEFORE_CLOSE = timedelta(minutes=15)  # placeholder
DECISION_MINUTES = 15  # a decision older than this is dropped, as for crypto
LIVE = ("active", "paused")  # runs that keep a book
OPEN = ("waiting", "placing")  # rebalances not over yet
MODES = {"approve": "Approve each trade", "auto": "Auto-trade"}
BILLIONTH = stocks.BILLIONTH
NOT_OPEN = stocklevels.NOT_OPEN
HALTED = "Trading is on hold for this mix while we check something."
RULE_HALTED = "Trading is on hold for this kind of rule while we check something."
KILL = "Trading is on hold for everyone while we check something."
ASK_AGAIN = "asks again in a later session if it's still off its mix."
LOOKS_AGAIN = "looks again after the next close."  # a stock rule's: it decides again at the next session's look
RULE_PREFIX = "rule:"  # a stock rule's run: mix is "rule:<template>"
# Rules that keep no book and sell only your own free shares (Take profit, Trailing stop): their orders count as yours.
SELLS_YOURS = tuple(f"{RULE_PREFIX}{k}" for k, t in sr.TEMPLATES.items() if not t.buys)


def is_rule(run: StockSubscription | str) -> bool:
    """A stock rule's run (or its `mix`), not a stock mix's."""
    return (run if isinstance(run, str) else run.mix).startswith(RULE_PREFIX)


def known_mix(slug: str) -> bool:
    """An Osprey mix's slug, "own-stocks", or a stock rule template's "rule:<template>" (the admin halt's names)."""
    if slug.startswith(RULE_PREFIX):
        return slug.removeprefix(RULE_PREFIX) in sr.TEMPLATES
    return slug == OWN or any(m.slug == slug for m in sm.STOCK_MIXES)


def name_of(mix: str) -> str:
    """A mix's name, or for "rule:<template>" every rule of that kind ("Buy the dip (stock rules)")."""
    if mix.startswith(RULE_PREFIX):
        return f"{sr.TEMPLATES[mix.removeprefix(RULE_PREFIX)].name} (stock rules)"
    return OWN_NAME if mix == OWN else sm.stock_mix_by_slug(mix).name


def run_name(run: StockSubscription) -> str:
    """A run's own name: a stock rule's ("Buy the SPY dip"), your own mix's if you gave it one, else its mix's."""
    if is_rule(run):
        return str(run.settings.get("name") or sr.default_name(run.settings))
    session = object_session(run)
    return (mixnames.get(session, run.id) if run.mix == OWN and session is not None else None) or name_of(run.mix)


def _word(run: StockSubscription) -> str:
    return "rule" if is_rule(run) else "mix"


def _verb(run: StockSubscription) -> str:
    """What a run's rebalance is called: a stock rule's is a trade."""
    return "trade" if is_rule(run) else "rebalance"


def _halted(run: StockSubscription) -> str:
    return RULE_HALTED if is_rule(run) else HALTED


def _again(run: StockSubscription, name: str) -> str:
    """When a run that didn't trade tries again: "Steady mix asks again in a later session ..."."""
    return f"{name} {LOOKS_AGAIN if is_rule(run) else ASK_AGAIN}"


def rule_why(name: str, items: Sequence[Mapping[str, Any]]) -> str:
    """A stock rule's trade, why: 'Your rule “Buy the SPY dip”: stop-loss. SPY closed at $529.80, ...' from its
    actions' (or legs') labels and whys, in their order."""
    parts = []
    for i, a in enumerate(items):
        label = str(a.get("label") or "trade")
        parts.append(f"{label if i == 0 else label[:1].upper() + label[1:]}. {a.get('why') or ''}".strip())
    return f"Your rule “{name}”: " + " ".join(parts)


def _m(cents: int) -> str:
    return f"${cents / 100:,.2f}"


def _money(d: Decimal) -> str:
    return _m(to_cents(d))


def _f(d: Decimal) -> float:
    return float(d.quantize(Decimal("0.01")))


def _et(t: datetime) -> str:
    """3:45 pm, New York time."""
    t = t.astimezone(NEW_YORK)
    return f"{t.hour % 12 or 12}:{t.minute:02d} {'am' if t.hour < 12 else 'pm'}"


def _pct(x: Decimal | float) -> str:
    return f"{float(x):.1f}".removesuffix(".0") + "%"


def short_why(why: str) -> str:
    """A decision's reason in a few words, for Activity: "monthly rebalance"."""
    if why.startswith("Starting position"):
        return "starting position"
    if why.startswith("Monthly rebalance"):
        return "monthly rebalance"
    if why.startswith("Monthly check"):
        return "monthly check"
    if " drifted to " in why:
        return "rebalance after a drift"
    if "drop guard lets go" in why:
        return "drop guard let go"
    if why.startswith("Your mix fell"):
        return "drop guard"
    if "closed below" in why:
        return "gain protection on"
    if "closed above" in why:
        return "gain protection off"
    return "rebalance"


# --- the catalog ---

def catalog_json(now: datetime) -> list[dict[str, Any]]:
    """The five Osprey mixes in level order (StockMix), each holding named as the broker names it. Works with stocks
    off (names are then the symbols): the owner always sees the mixes."""
    svc = get_stocks()
    names: dict[str, str] = {}
    if svc.on:
        try:
            names = {s: a.name for s, a in svc.assets(now).items()}
        except BrokerError:
            pass
    out = []
    for spec in sm.STOCK_MIXES:
        j = spec.to_json()
        j["holdings"] = [h | {"name": names.get(h["symbol"], h["symbol"])} for h in j["holdings"]]
        out.append(j)
    return out


# --- the trading window ---

@dataclass(frozen=True)
class Window:
    is_open: bool  # the market, now
    inside: bool  # trading now: open, past 10:00 New York, and not yet 15 minutes before the close
    start: datetime  # today's 10:00 New York
    end: datetime  # 15 minutes before the next close: a waiting rebalance expires then
    today: str  # New York date
    next_open: datetime


def last_weekday(day: date) -> date:
    """The weekday before `day`: Test it first's last day. The day after a holiday this names the holiday; the
    test's daily bars still end at the session before it."""
    d = day - timedelta(days=1)
    while d.weekday() >= 5:
        d -= timedelta(days=1)
    return d


def last_session(now: datetime) -> str | None:
    """The last session that closed before today (New York): the day of SPY's last daily bar. The day after a holiday
    it is the session before the holiday, as in Test it first's backtest, so a new month's rebalance comes on the
    month's second session in both. None when the bars can't be read: no run is decided then."""
    day = now.astimezone(NEW_YORK).date()
    try:
        bars = get_stocks().daily([sm.BENCHMARK], day - timedelta(days=1), 1, now).get(sm.BENCHMARK)
    except BrokerError as e:
        log.warning("SPY's daily bars can't be read: %s", e.message)
        return None
    return bars[-1].day.isoformat() if bars else None


def window(now: datetime) -> Window | None:
    """None when stocks are off or Alpaca's clock can't be read."""
    svc = get_stocks()
    if not svc.on:
        return None
    try:
        clock = svc.clock(now)
    except BrokerError:
        return None
    day = now.astimezone(NEW_YORK).date()
    start = datetime.combine(day, WINDOW_START, NEW_YORK)
    end = clock.next_close - WINDOW_END_BEFORE_CLOSE
    return Window(clock.is_open, clock.is_open and start <= now < end, start, end, day.isoformat(), clock.next_open)


def next_check(run: StockSubscription, w: Window | None, now: datetime) -> datetime | None:
    """When the run is next looked at: now (in the window, not yet decided today), today's 10:00 (not yet decided
    today), or the next session's. None for a run that isn't active, or when the market's hours can't be read."""
    if run.status != "active" or w is None:
        return None
    if w.inside and run.last_session != w.today:
        return now
    if w.is_open and now < w.start and run.last_session != w.today:
        return w.start.astimezone(UTC)
    return datetime.combine(w.next_open.astimezone(NEW_YORK).date(), WINDOW_START, NEW_YORK).astimezone(UTC)


# --- books, free cash and free shares ---

@dataclass(frozen=True)
class Book:
    cash: Decimal  # USD it may spend; a buy not final yet is kept out of it in full
    shares: dict[str, Decimal]
    pending: Decimal = Decimal(0)  # the part of buys not final yet that hasn't filled: on its way to shares

    def value(self, prices: Mapping[str, Decimal]) -> Decimal | None:
        """Cash, buys on their way, and the shares at `prices`; None when a held symbol has no price."""
        total = self.cash + self.pending
        for sym, q in self.shares.items():
            if q > 0:
                p = prices.get(sym)
                if p is None:
                    return None
                total += q * p
        return total


def book(session: Session, run: StockSubscription) -> Book:
    """A run's cash and shares, from the fills of its own orders: allocation, less buys (a buy not final yet keeps
    the larger of what it asked and what filled), plus sells, plus the reconcile's trims. Take profit and Trailing
    stop keep none: what they sell was yours, and the money from it is yours."""
    if run.mix in SELLS_YOURS:
        return Book(Decimal(0), {})
    cash, pending = Decimal(run.allocation_cents) / 100, Decimal(0)
    shares: dict[str, Decimal] = {}
    rows = session.scalars(select(StockOrder).join(StockMixOrder, StockMixOrder.order_id == StockOrder.id)
                           .where(StockMixOrder.subscription_id == run.id))
    for o in rows:
        got = o.filled_qty or Decimal(0)
        paid = got * (o.filled_price or Decimal(0))
        if o.side == "buy":
            kept = paid if o.status in NOT_OPEN else max(Decimal(o.usd_cents) / 100, paid)
            cash -= kept
            pending += kept - paid
            shares[o.symbol] = shares.get(o.symbol, Decimal(0)) + got
        else:
            cash += paid
            shares[o.symbol] = shares.get(o.symbol, Decimal(0)) - got
    for sym, q in (run.adjust or {}).items():
        shares[sym] = shares.get(sym, Decimal(0)) + Decimal(str(q))
    return Book(cash, {s: q for s, q in shares.items() if q != 0}, pending)


def account_of(run: StockSubscription) -> str:
    return cache_key(run.owner, run.user_key)


def runs_on(session: Session, key: str) -> list[StockSubscription]:
    """The runs that keep a book on one stock account (active and paused): on Osprey's, every Demo customer's."""
    owner, user_key = stocks.split_key(key)
    q = select(StockSubscription).where(StockSubscription.status.in_(LIVE), StockSubscription.owner == owner)
    if user_key is not None:
        q = q.where(StockSubscription.user_key == user_key)
    return list(session.scalars(q.order_by(StockSubscription.created_at)))


def _orders_on(key: str) -> Select[StockOrder]:
    owner, user_key = stocks.split_key(key)
    q = select(StockOrder).where(StockOrder.owner == owner)
    return q if user_key is None else q.where(StockOrder.user_key == user_key)


@dataclass(frozen=True)
class FreeCash:
    free: Decimal  # what a hand buy, a new mix or a new rule may spend (can be below 0)
    mixes: Decimal  # kept in the books of stock mixes and rules
    waiting: Decimal  # kept for buys sent but not filled yet (the broker's cash hasn't dropped for them)

    def kept_text(self) -> str:
        if self.mixes > 0 and self.waiting > 0:
            return (f"{_money(self.mixes)} is kept for stock mixes and rules and {_money(self.waiting)} for buys "
                    "still waiting to fill.")
        if self.mixes > 0:
            return f"{_money(self.mixes)} is kept for stock mixes and rules."
        return f"{_money(self.waiting)} is kept for buys still waiting to fill."


def free_cash(session: Session, key: str, account_cash: Decimal) -> FreeCash:
    """The paper account's cash less every run's book cash and every buy not filled yet. Hold the account's lock
    from this check until the order or run that spends it is committed."""
    mixes = sum((max(book(session, r).cash, Decimal(0)) for r in runs_on(session, key)), Decimal(0))
    waiting = Decimal(0)
    for o in session.scalars(_orders_on(key).where(StockOrder.side == "buy", StockOrder.status.not_in(NOT_OPEN))):
        paid = (o.filled_qty or Decimal(0)) * (o.filled_price or Decimal(0))
        waiting += max(Decimal(o.usd_cents) / 100 - paid, Decimal(0))
    return FreeCash(account_cash - mixes - waiting, mixes, waiting)


def in_mixes(session: Session, key: str) -> dict[str, Decimal]:
    """Shares the runs' books (stock mixes and rules that buy) hold on one paper account, per symbol."""
    out: dict[str, Decimal] = {}
    for r in runs_on(session, key):
        for sym, q in book(session, r).shares.items():
            if q > 0:
                out[sym] = out.get(sym, Decimal(0)) + q
    return out


def waiting_hand_sells(session: Session, key: str, symbol: str, price: Decimal) -> Decimal:
    """Shares that hand sells not final yet will sell: not free for another sell. A hand sell goes by shares (an
    older one in dollars is counted at `price`)."""
    total = Decimal(0)
    for o in session.scalars(_orders_on(key).where(StockOrder.side == "sell", StockOrder.symbol == symbol,
                                                   StockOrder.status.not_in(NOT_OPEN), stocklevels.hand_orders())):
        asked = o.qty if o.qty is not None else (Decimal(o.usd_cents) / 100 / price if price > 0 else Decimal(0))
        total += max(asked - (o.filled_qty or Decimal(0)), Decimal(0))
    return total


def _held_on(key: str, h: stocks.Holdings) -> dict[str, Decimal]:
    return {p.symbol: p.qty for p in h.positions}


def _capped(b: Book, held: Mapping[str, Decimal]) -> dict[str, Decimal]:
    """The book's shares, never more than the paper account holds, in whole billionths."""
    out = {}
    for sym, q in b.shares.items():
        have = min(q, held.get(sym, Decimal(0))).quantize(BILLIONTH, ROUND_DOWN)
        if have > 0:
            out[sym] = have
    return out


def _qty_text(q: Decimal | float) -> str:
    d = Decimal(str(q)).quantize(BILLIONTH, ROUND_DOWN)
    return f"{d.normalize():f}"


# --- JSON ---

def _quotes(symbols: Sequence[str], now: datetime) -> dict[str, StockQuote]:
    svc = get_stocks()
    return svc.quotes(list(symbols), now) if svc.on and symbols else {}


def _names(now: datetime) -> dict[str, str]:
    svc = get_stocks()
    if not svc.on:
        return {}
    try:
        return {s: a.name for s, a in svc.assets(now).items()}
    except BrokerError:
        return {}


def _settings_symbols(settings: Mapping[str, Any]) -> list[str]:
    return [h["symbol"] for h in settings.get("holdings", [])]


def run_json(session: Session, run: StockSubscription, now: datetime, w: Window | None = None) -> dict[str, Any]:
    """The API's StockSubscription. A stopped run shows no book: its shares and cash became the customer's."""
    from . import topups

    name = run_name(run)
    targets: dict[str, float] = (run.state or {}).get("targets") or sm.targets_for(run.settings)
    b = book(session, run) if run.status != "stopped" else Book(Decimal(0), {})
    listed = _settings_symbols(run.settings)
    symbols = list(dict.fromkeys([*listed, *targets, *(s for s, q in b.shares.items() if q > 0)]))
    quotes = _quotes(symbols, now)
    prices = {s: q.price for s, q in quotes.items()}
    value = b.value(prices) if run.status != "stopped" else None
    names = _names(now)
    holdings = []
    for sym in symbols:
        q = max(b.shares.get(sym, Decimal(0)), Decimal(0))
        target = float(targets.get(sym, 0.0))
        if q <= 0 and target <= 0 and sym not in listed:
            continue
        v = q * prices[sym] if sym in prices else None
        holdings.append({"symbol": sym, "name": names.get(sym, sym), "qty": float(q),
                         "valueUsd": _f(v) if v is not None and run.status != "stopped" else None,
                         "nowPct": round(float(v / value * 100), 1) if v is not None and value else None,
                         "targetPct": round(target * 100, 2)})
    last = session.scalars(select(StockRebalance).where(StockRebalance.subscription_id == run.id,
                                                        StockRebalance.status == "done")
                           .order_by(StockRebalance.created_at.desc())).first()
    waiting = session.scalars(select(StockRebalance.id).where(StockRebalance.subscription_id == run.id,
                                                              StockRebalance.status == "waiting")).first()
    return {"id": run.id, "mix": run.mix, "name": name, "own": run.mix == OWN, "version": run.version,
            "owner": run.owner, "ownerName": OWNER_NAME[run.owner], "mode": run.mode,
            "allocationUsd": usd(run.allocation_cents), "valueUsd": _f(value) if value is not None else None,
            "cashUsd": _f(max(b.cash, Decimal(0))), "holdings": holdings, "settings": run.settings,
            "status": run.status, "pausedReason": run.paused_reason, "lossLimitPct": run.loss_limit_pct,
            "createdAt": iso(run.created_at), "lastRebalanceAt": iso(last.created_at) if last else None,
            "lastRebalanceWhy": short_why(last.why).capitalize() if last else None, "waitingRebalanceId": waiting,
            "autoTopUp": topups.to_json(session, run.id) if run.status != "stopped" else None,
            "nextCheckAt": iso(next_check(run, w if w is not None else window(now), now))}


def rebalance_json(session: Session, rb: StockRebalance) -> dict[str, Any]:
    """The API's StockRebalance (`kind` mix or rule; mixName is a rule's own name). A leg's status is its order's (the
    broker's), else "refused" or "skipped" (never sent), else null (not sent yet)."""
    run = session.get(StockSubscription, rb.subscription_id)
    ids = [leg["orderId"] for leg in rb.legs]
    orders = {o.id: o for o in session.scalars(select(StockOrder).where(StockOrder.id.in_(ids)))} if ids else {}
    legs = []
    for leg in rb.legs:
        o = orders.get(leg["orderId"])
        legs.append({"symbol": leg["symbol"], "side": leg["side"], "usd": usd(leg["usdCents"]),
                     "qty": float(leg["qty"]) if leg.get("qty") is not None else None,
                     "status": o.status if o is not None else leg.get("status")})
    return {"id": rb.id, "subscriptionId": rb.subscription_id, "mixName": run_name(run) if run else "",
            "kind": "rule" if run is not None and is_rule(run) else "mix",
            "owner": run.owner if run is not None else "osprey",
            "createdAt": iso(rb.created_at), "expiresAt": iso(rb.expires_at), "why": rb.why, "mode": rb.mode,
            "status": rb.status, "statusReason": rb.status_reason, "legs": legs}


def list_runs(session: Session, user_key: str, rules: bool = False) -> list[StockSubscription]:
    """Active and paused stock mixes (newest first), then the last 10 stopped; with `rules`, the stock rules
    instead."""
    kind = StockSubscription.mix.startswith(RULE_PREFIX)
    kind = kind if rules else ~kind
    live = session.scalars(select(StockSubscription).where(
        StockSubscription.user_key == user_key, StockSubscription.status.in_(LIVE), kind)
        .order_by(StockSubscription.created_at.desc()))
    stopped = session.scalars(select(StockSubscription).where(
        StockSubscription.user_key == user_key, StockSubscription.status == "stopped", kind)
        .order_by(StockSubscription.stopped_at.desc()).limit(10))
    return [*live, *stopped]


def get_run(session: Session, user_key: str, run_id: str) -> StockSubscription:
    """One of your stock mixes (never a stock rule: stockrules.get_rule)."""
    run = session.get(StockSubscription, run_id)
    if run is None or run.user_key != user_key or is_rule(run):
        raise not_found("We couldn't find that stock mix.")
    return run


def list_rebalances(session: Session, user_key: str, status: str | None) -> list[StockRebalance]:
    q = select(StockRebalance).where(StockRebalance.user_key == user_key)
    if status:
        q = q.where(StockRebalance.status == status)
    return list(session.scalars(q.order_by(StockRebalance.created_at.desc()).limit(50)))


# --- start, change, stop ---

def _permission(session: Session, user_key: str, now: datetime) -> Permission | None:
    """The auto-trading permission when it is on (one permission for all automatic trading, crypto and stocks)."""
    p = session.get(Permission, user_key)
    return p if p is not None and p.status == "active" and p.expires_at is not None and p.expires_at > now else None


def _check_mode(session: Session, user_key: str, mode: str, now: datetime) -> None:
    """Auto-trade on any access tier, Training wheels too (owner, 2026-12-15), with the auto-trading permission."""
    if mode != "auto":
        return
    if _permission(session, user_key, now) is None:
        raise bad_request("permission_needed", "Auto-trade needs the auto-trading permission. Turn it on in Account, "
                                               "or start with Approve each trade.")


def _loss_limit(spec: sm.StockMixSpec | None, pct: float | None) -> int:
    if pct is None:
        return spec.loss_limit_pct if spec is not None else sm.OWN_LOSS_LIMIT_PCT
    try:
        return sm.validate_loss_limit(pct)
    except ValueError as e:
        raise bad_request("bad_loss_limit", str(e)) from None


def _same_settings(a: Mapping[str, Any] | None, b: Mapping[str, Any]) -> bool:
    try:
        return sm.validate_stock_settings(a) == b
    except ValueError:
        return False


def _check_test(session: Session, user_key: str, settings: Mapping[str, Any], test_id: str | None) -> None:
    """Your own stock mix starts only after Test it first ran for exactly these settings. A test that failed (not
    enough history, say) counts too: a data gap never blocks a customer."""
    t = session.get(StockTest, test_id) if test_id else None
    if (t is None or t.user_key != user_key or t.status not in ("done", "failed")
            or not _same_settings(t.settings, settings)):
        raise bad_request("test_needed", "Test it first: run the test for these exact holdings before you start.")


def _check_not_running(session: Session, user_key: str, mix: str) -> None:
    """One run of an Osprey mix at a time (Your own stock mix may run more than once)."""
    if session.scalars(select(StockSubscription.id).where(
            StockSubscription.user_key == user_key, StockSubscription.mix == mix,
            StockSubscription.status.in_(LIVE))).first() is not None:
        raise bad_request("already_running", f"You're already running {name_of(mix)}.")


def start(session: Session, user: User, now: datetime, *, mix: str, allocation_cents: int, mode: str,
          settings: Mapping[str, Any] | None = None, test_id: str | None = None,
          loss_limit_pct: float | None = None, real_money: bool | None = None,
          name: str | None = None) -> StockSubscription:
    """Starts a run with `allocation_cents` of the stock account's free stock cash, kept in its book, on the account
    new things go to now (stocks.broker_for; `real_money`: realmoney.check_choice; on real money, within the caps:
    realmoney.check_start). Its first trades come at the next check in the trading window. Commits. An Osprey mix
    runs on its own settings (any given are ignored: Make it mine starts Your own stock mix) and keeps its name;
    `name` is for Your own stock mix."""
    svc = get_stocks()
    if not svc.on:
        raise ApiError(503, "stocks_off", stocks.OFF)
    spec = None
    if mix != OWN:
        try:
            spec = sm.stock_mix_by_slug(mix)
        except KeyError:
            raise bad_request("unknown_mix", "We don't have that stock mix.") from None
    if strategy_halted(session, mix):
        raise bad_request("strategy_halted", HALTED)
    try:
        full = spec.settings if spec is not None else sm.validate_stock_settings(
            settings, can_trade=lambda s: svc.asset(s, now) is not None)
    except ValueError as e:
        raise bad_request("bad_settings", str(e)) from None
    profile = stocklevels.get_profile(session, user.key)
    for h in full["holdings"]:
        asset = svc.asset(h["symbol"], now)
        if asset is None:
            raise bad_request("bad_settings", f"{h['symbol']} can't be traded here.")
        stocklevels.check_locked(profile, asset, "buy", now)  # your access: funds only on Training wheels
    limit = _loss_limit(spec, loss_limit_pct)
    if allocation_cents < MIN_ALLOCATION_CENTS:
        raise bad_request("too_small", "A stock mix starts at $100.")
    _check_mode(session, user.key, mode, now)
    if spec is None:
        _check_test(session, user.key, full, test_id)
    else:
        _check_not_running(session, user.key, mix)
    owner, broker = stocks.broker_for(session, user.key)  # 503 broker_signin
    realmoney.check_choice(session, user.key, owner, real_money)
    key = cache_key(owner, user.key)
    with accounts.account_lock(lock_key(key)):
        broker = stocks.broker_at(session, owner, user.key)  # again, under the lock: real money may have just gone off
        try:
            h = svc.holdings(key, broker, now, fresh=True)
        except BrokerError as e:
            raise ApiError(503, "broker_unavailable", e.message) from None
        if spec is not None:
            _check_not_running(session, user.key, mix)  # again: two taps of Start at once, the second sees the first
        if owner == realmoney.OWNER:  # its first buy of its largest holding, and its money, within the caps
            top = max(Decimal(str(x["pct"])) for x in full["holdings"])
            realmoney.check_start(session, user.key, broker, allocation_cents,
                                  to_cents(Decimal(allocation_cents) * top / 10000), "mix", now)
        free = free_cash(session, key, h.account.cash)
        if allocation_cents > to_cents(max(free.free, Decimal(0))):
            raise bad_request("not_enough_cash", f"You have {_money(max(free.free, Decimal(0)))} of stock cash free, "
                                                 "so this mix wasn't started.")
        run = StockSubscription(id=new_id(), user_key=user.key, mix=mix, version=spec.version if spec else 1,
                                owner=owner, mode=mode, allocation_cents=allocation_cents, settings=dict(full),
                                state={}, adjust={}, status="active", loss_limit_pct=float(limit),
                                peak_cents=allocation_cents, test_id=test_id if spec is None else None,
                                created_at=now)
        session.add(run)
        if spec is None:
            mixnames.save(session, run.id, name)
        ledger.add_entry(session, user_key=user.key, kind="subscription_started", now=now,
                         title=f"Started {run_name(run)}",
                         detail=f"{_m(allocation_cents)} kept for it from your stock cash. {MODES[mode]}, in "
                                f"{OWNER_NAME[owner]}.", amount_cents=allocation_cents, ref_id=run.id)
        session.commit()
    return run


def _live_value(session: Session, run: StockSubscription, now: datetime) -> Decimal | None:
    b = book(session, run)
    quotes = _quotes([s for s, q in b.shares.items() if q > 0], now)
    return b.value({s: q.price for s, q in quotes.items()})


def update(session: Session, user: User, run: StockSubscription, now: datetime, *, paused: bool | None = None,
           mode: str | None = None, loss_limit_pct: float | None = None,
           allocation_cents: int | None = None, rename: str | None = None) -> None:
    """Rename (your own mix; empty takes the name off), pause (a waiting rebalance is skipped), resume (its high
    starts again from today's value), switch mode, change the loss limit or its money (_reallocate). Commits. Stock
    rules use it too (all but the name and the loss limit)."""
    name = run_name(run)
    with accounts.account_lock(lock_key(account_of(run))):
        session.refresh(run)
        if run.status == "stopped":
            raise bad_request("stopped", f"{name} has stopped. Start it again from Strategies." if not is_rule(run)
                              else f"{name} has stopped. Make a new rule in Strategies.")
        changes = []
        if rename is not None:
            if run.mix != OWN:
                raise bad_request("bad_change", "Only your own mixes can be named.")
            old_name = name
            mixnames.save(session, run.id, rename)
            name = run_name(run)
            if name != old_name:
                changes.append(f"renamed from {old_name}")
        if mode is not None and mode != run.mode:
            _check_mode(session, user.key, mode, now)
            run.mode = mode
            changes.append(MODES[mode])
        if loss_limit_pct is not None:
            pct = _loss_limit(None, loss_limit_pct)
            if pct != run.loss_limit_pct:
                run.loss_limit_pct = float(pct)
                changes.append(f"loss limit {pct}%")
        if allocation_cents is not None and allocation_cents != run.allocation_cents:
            delta = allocation_cents - run.allocation_cents
            _reallocate(session, user.key, run, allocation_cents, now)
            changes.append(f"added {_m(delta)}" if delta > 0 else f"took out {_m(-delta)}")
        if paused is True and run.status == "active":
            run.status, run.paused_reason = "paused", "user"
            _skip_open(session, run, now, f"Skipped when you paused the {_word(run)}.")
            changes.append("paused")
        elif paused is False and run.status == "paused":
            value = _live_value(session, run, now)
            run.status, run.paused_reason = "active", None
            if value is not None:
                run.peak_cents = to_cents(value)
            changes.append("running again")
        if changes:
            text = "; ".join(changes)
            ledger.add_entry(session, user_key=user.key, kind="subscription_changed", now=now,
                             title=f"Changed {name}", detail=text[:1].upper() + text[1:] + ".", ref_id=run.id)
        session.commit()


def add_money(session: Session, user: User, run: StockSubscription, cents: int, now: datetime) -> None:
    """An auto top-up (topups.py): `cents` more of free stock cash, as when the customer adds it. Commits."""
    with accounts.account_lock(lock_key(account_of(run))):
        session.refresh(run)
        if run.status == "active":
            _reallocate(session, user.key, run, run.allocation_cents + cents, now)
            ledger.add_entry(session, user_key=user.key, kind="subscription_changed", now=now,
                             title=f"Topped up {run_name(run)}", detail=f"Auto top-up: added {_m(cents)}.",
                             amount_cents=cents, ref_id=run.id)
        session.commit()


def _reallocate(session: Session, user_key: str, run: StockSubscription, cents: int, now: datetime) -> None:
    """Moves free stock cash into the run's book, or its cash back out (nothing is sold). Money added is invested by
    a mix's next decision (`state["added"]`); a stock rule keeps it as cash for its next buys. Its highs move in step
    (money.moved_peak), so moving money never counts as a rise or a fall. Does not commit; hold the account's lock."""
    from .stockrules import buy_cents

    if run.mix in SELLS_YOURS:
        raise bad_request("bad_change", "This rule only sells shares you hold, so it has no money of its own.")
    if cents < MIN_ALLOCATION_CENTS:
        raise bad_request("too_small", f"Keep at least $100 in a stock {_word(run)}.")
    if is_rule(run) and buy_cents(run.settings["params"], cents) > cents:
        raise bad_request("too_small", "Keep at least the amount of one buy in it.")
    delta, b = cents - run.allocation_cents, book(session, run)
    if delta > 0:
        key = account_of(run)
        broker = stocks.broker_at(session, run.owner, run.user_key)
        try:
            h = get_stocks().holdings(key, broker, now, fresh=True)
        except BrokerError as e:
            raise ApiError(503, "broker_unavailable", e.message) from None
        if run.owner == realmoney.OWNER:
            if is_rule(run):
                buy = buy_cents(run.settings["params"], cents)
            else:
                top = max(Decimal(str(x["pct"])) for x in run.settings["holdings"])
                buy = to_cents((max(b.cash, Decimal(0)) * 100 + delta) * top / 10000)
            realmoney.check_start(session, user_key, broker, delta, buy, _word(run), now)
        free = max(free_cash(session, key, h.account.cash).free, Decimal(0))
        if delta > to_cents(free):
            raise bad_request("not_enough_cash", f"You have {_money(free)} of stock cash free.")
    else:
        if session.scalars(select(StockRebalance.id).where(StockRebalance.subscription_id == run.id,
                                                           StockRebalance.status.in_(OPEN))).first() is not None:
            raise bad_request("rebalancing", f"It has a {_verb(run)} under way or waiting for you. Take money out "
                                             "after.")
        if -delta > to_cents(max(b.cash, Decimal(0))):
            raise bad_request("not_enough_cash", f"Only {_money(max(b.cash, Decimal(0)))} of this {_word(run)} is "
                                                 "cash right now, and nothing is sold to free up more.")
    value = _live_value(session, run, now)
    run.allocation_cents = cents
    state = dict(run.state or {})
    if value is not None and value > 0:
        before = to_cents(value)
        run.peak_cents = moved_peak(run.peak_cents, before, before + delta) or run.peak_cents
        if state.get("peak"):  # the drop guard's own high, in dollars
            state["peak"] = float(state["peak"]) * (before + delta) / before
    else:
        run.peak_cents = max(run.peak_cents + delta, 0)
    if delta > 0 and state and not is_rule(run):
        state["added"] = True
    run.state = state


def stop(session: Session, user: User, run: StockSubscription, now: datetime) -> None:
    """Stops a run (a stock rule too: Delete). Nothing is sold: its shares and cash become the customer's to trade by
    hand. Commits."""
    name = run_name(run)
    with accounts.account_lock(lock_key(account_of(run))):
        session.refresh(run)
        if run.status == "stopped":
            return
        run.status, run.stopped_at = "stopped", now
        _skip_open(session, run, now, f"Cancelled when you stopped the {_word(run)}.")
        where = "your real-money account" if run.owner == realmoney.OWNER else "your paper account"
        detail = (f"Nothing was sold: its shares stay in {where} and are yours to sell by hand, and its cash is free "
                  "stock cash again.")
        if run.mix in SELLS_YOURS:
            detail = "Nothing was sold: your shares stay as they are."
        elif is_rule(run):
            detail += " Its stop-loss no longer watches them."
        ledger.add_entry(session, user_key=user.key, kind="subscription_stopped", now=now, title=f"Stopped {name}",
                         detail=detail, ref_id=run.id)
        session.commit()


def stop_paper(session: Session, run: StockSubscription, now: datetime, why: str) -> None:
    """A run in a paper account stops because pretend money left people's own books (pretend.py). Nothing is sold. Does
    not commit; hold the account's lock."""
    run.status, run.stopped_at = "stopped", now
    _skip_open(session, run, now, why)


def stop_own(session: Session, user_key: str, now: datetime) -> None:
    """Your own paper account was disconnected: the runs in it stop (a new connection may be another account). Nothing
    is sold. Does not commit; hold the account's lock."""
    for run in runs_on(session, cache_key("own", user_key)):
        name = run_name(run)
        run.status, run.paused_reason, run.stopped_at = "stopped", "disconnected", now
        _skip_open(session, run, now, "Cancelled when you disconnected your paper account.")
        ledger.add_entry(session, user_key=user_key, kind="subscription_stopped", now=now, title=f"Stopped {name}",
                         detail=f"Your own paper account was disconnected, so {name} stopped. Nothing was sold.",
                         ref_id=run.id)


def stop_real(session: Session, user_key: str, now: datetime, by_you: bool = True) -> None:
    """Real money was turned off (by you, or at a start because it isn't set up on the server any more): the runs in
    the real-money account stop, and what waits for an OK is skipped. Nothing is sold. Does not commit; hold the
    account's lock."""
    why = "You turned off real money" if by_you else "Real money isn't set up on the server any more"
    when = "when you turned off real money" if by_you else "when real money was turned off"
    for run in runs_on(session, cache_key(realmoney.OWNER, user_key)):
        name = run_name(run)
        run.status, run.paused_reason, run.stopped_at = "stopped", "real_money_off", now
        _skip_open(session, run, now, f"Cancelled {when}.")
        ledger.add_entry(session, user_key=user_key, kind="subscription_stopped", now=now, title=f"Stopped {name}",
                         detail=f"{why}, so {name} stopped. Nothing was sold: its shares stay in your real-money "
                                "account.", ref_id=run.id)


def skip_waiting(session: Session, user_key: str, now: datetime, reason: str) -> int:
    """Skips every waiting rebalance of a customer (Pause everything; set user.paused first). Returns how many.
    Commits under each paper account's lock, with whatever the session holds (the pause): an Approve waiting for the
    lock then sees the pause and the skip, and one that got there first has its rebalance placing, not skipped."""
    n = 0
    keys = sorted({account_of(r) for r in session.scalars(select(StockSubscription).where(
        StockSubscription.user_key == user_key, StockSubscription.status.in_(LIVE)))})
    for key in keys:
        with accounts.account_lock(lock_key(key)):
            for run in list(session.scalars(select(StockSubscription).where(
                    StockSubscription.user_key == user_key, StockSubscription.status.in_(LIVE)))):
                if account_of(run) == key:
                    n += _skip_open(session, run, now, reason)
            session.commit()
    return n


def _skip_open(session: Session, run: StockSubscription, now: datetime, reason: str) -> int:
    """Skips the run's waiting rebalance, if any (one being placed finishes: its legs not sent yet are refused once
    the run isn't active). Returns how many were skipped. Does not commit; hold the account's lock."""
    n = 0
    for rb in session.scalars(select(StockRebalance).where(StockRebalance.subscription_id == run.id,
                                                           StockRebalance.status == "waiting")
                              .execution_options(populate_existing=True)):
        rb.status, rb.decided_at, rb.status_reason = "skipped", now, reason
        ledger.close_approval_message(session, rb.id, "skipped")
        ledger.add_entry(session, user_key=run.user_key, kind="approval_skipped", now=now,
                         title=f"Skipped: {run_name(run)} {_verb(run)}", why=rb.why, ref_id=rb.id,
                         detail=f"{reason} Nothing was traded.")
        n += 1
    return n


# --- the engine's work list, and its decisions ---

def _needed(run: StockSubscription, b: Book) -> set[str]:
    """Every symbol a run's decision prices: its holdings, T-bills when it has gain protection, and what it holds."""
    out = set(_settings_symbols(run.settings)) | {s for s, q in b.shares.items() if q > 0}
    if run.settings.get("protectPct"):
        out.add(sm.TBILL)
    return out


def snapshot(run: StockSubscription, b: Book, quotes: Mapping[str, StockQuote]) -> tuple[dict[str, float], int] | None:
    """The book at the last session's closes (each quote's prevClose, so it holds still through the session): its
    weights ({symbol: share, "cash": share}) and value in cents. None when a symbol has no close."""
    closes: dict[str, Decimal] = {}
    for sym in _needed(run, b):
        q = quotes.get(sym)
        if q is None or q.prev_close is None:
            return None
        closes[sym] = q.prev_close
    value = b.value(closes)
    if value is None or value <= 0:
        return None
    weights = {s: round(float(q * closes[s] / value), 6) for s, q in sorted(b.shares.items()) if q > 0}
    weights["cash"] = round(float((b.cash + b.pending) / value), 6)
    return weights, to_cents(value)


def rev(run: StockSubscription, weights: Mapping[str, float], value_cents: int, as_of: str) -> str:
    """Names what a decision was made from (settings, state, the book at the close, the session): a decision for
    anything else is dropped, and the engine decides again from the new list."""
    rounded = {s: round(w, 4) for s, w in sorted(weights.items())}
    raw = json.dumps([run.settings, run.state or {}, rounded, value_cents, as_of], sort_keys=True)
    return hashlib.sha256(raw.encode()).hexdigest()[:16]


def _offered(session: Session, now: datetime) -> list[StockSubscription]:
    """The runs the engine may decide for now, before their prices are checked."""
    w = window(now)
    if w is None or not w.inside or kill_switch_on(session):
        return []
    halted = halted_strategies(session)
    busy = set(session.scalars(select(StockRebalance.subscription_id).where(StockRebalance.status.in_(OPEN))))
    runs = session.scalars(select(StockSubscription).join(User, User.key == StockSubscription.user_key).where(
        StockSubscription.status == "active", User.paused.is_(False)).order_by(StockSubscription.created_at))
    return [r for r in runs if r.mix not in halted and r.last_session != w.today and r.id not in busy]


def _holdings_of(session: Session, run: StockSubscription, now: datetime) -> stocks.Holdings | None:
    """The run's paper account (kept 10 s), or None when it can't be read (stocks off, a new sign-in needed, or
    Alpaca can't be reached)."""
    try:
        return get_stocks().holdings(account_of(run), stocks.broker_at(session, run.owner, run.user_key), now)
    except (ApiError, BrokerError):
        return None


def work(session: Session, now: datetime) -> list[dict[str, Any]]:
    """GET /internal/strategies/stock-mix/work: the runs to decide for this session. A stock mix comes with its book
    at the last close; a stock rule (kind "rule") with its facts (stockrules.job). Empty outside the trading window,
    with the kill switch on, and for a run that is paused (or its customer), halted, already decided today, or
    waiting on a rebalance, and when SPY's daily bars (the last session) can't be read. A mix missing a price, and a
    Take profit or Trailing stop rule whose paper account can't be read, wait for a later list."""
    from . import stockrules

    runs = _offered(session, now)
    as_of = last_session(now) if runs else None
    if as_of is None:
        return []
    mixes = [r for r in runs if not is_rule(r)]
    books = {r.id: book(session, r) for r in mixes}
    quotes = _quotes(sorted({s for r in mixes for s in _needed(r, books[r.id])}), now)
    held: dict[str, stocks.Holdings | None] = {}  # read once per paper account
    out = []
    for run in runs:
        if is_rule(run):
            h = None
            if run.mix in SELLS_YOURS:
                key = account_of(run)
                if key not in held:
                    held[key] = _holdings_of(session, run, now)
                h = held[key]
                if h is None:
                    continue
            out.append(stockrules.job(session, run, as_of, h))
            continue
        snap = snapshot(run, books[run.id], quotes)
        if snap is None:
            continue
        weights, value_cents = snap
        out.append({"id": run.id, "settings": run.settings, "state": run.state or {},
                    "rev": rev(run, weights, value_cents, as_of), "asOf": as_of,
                    "book": {"weights": weights, "value": value_cents / 100}})
    return out


def run_ids(session: Session, ids: Sequence[str]) -> set[str]:
    """Which of these ids are stock mix runs (the rest are crypto subscriptions)."""
    if not ids:
        return set()
    return set(session.scalars(select(StockSubscription.id).where(StockSubscription.id.in_(list(ids)))))


def _taken_window(session: Session, run: StockSubscription, d: "DecisionIn", now: datetime) -> Window | None:
    """The window, when the decision is for what the run is now; else None (dropped). A stock mix's decision has
    targets (or none) and no actions; a stock rule's has actions (or none) and no targets."""
    rule = is_rule(run)
    if (rule and d.targets is not None) or (not rule and d.actions):
        return None
    if run.status != "active" or now - d.at > timedelta(minutes=DECISION_MINUTES):
        return None
    user = session.get(User, run.user_key)
    if user is None or user.paused or kill_switch_on(session) or strategy_halted(session, run.mix):
        return None
    w = window(now)
    if w is None or not w.inside or run.last_session == w.today:
        return None
    if session.scalars(select(StockRebalance.id).where(StockRebalance.subscription_id == run.id,
                                                       StockRebalance.status.in_(OPEN))).first() is not None:
        return None
    if rule:
        from . import stockrules

        as_of = last_session(now)
        h = _holdings_of(session, run, now) if run.mix in SELLS_YOURS else None
        if as_of is None or (run.mix in SELLS_YOURS and h is None):
            return None
        return w if stockrules.rev(run, stockrules.facts(session, run, h), as_of) == d.rev else None
    b = book(session, run)
    snap = snapshot(run, b, _quotes(sorted(_needed(run, b)), now))
    as_of = last_session(now)
    if snap is None or as_of is None or rev(run, *snap, as_of) != d.rev:
        return None
    return w


class NotPlanned(Exception):
    """A decision's trades can't be planned now: a price or the paper account can't be read, or (`message`) the run's
    own account needs a new sign-in. The decision isn't kept, so the engine decides the run again."""

    def __init__(self, message: str | None = None) -> None:
        super().__init__(message or "not planned")
        self.message = message


def take(session: Session, decisions: Sequence["DecisionIn"], now: datetime) -> tuple[int, int]:
    """Keeps each decision's state (the run is then done for the session) and turns a stock mix's targets, or a stock
    rule's actions (stockrules.decided), into a rebalance. Dropped: a decision for a run that isn't offered any more,
    made from another book, state or facts, or older than 15 minutes, and one whose trades can't be planned now
    (nothing is kept: the run stays on the work list and the engine decides it again, so a monthly rebalance or a
    stop-loss isn't lost). Returns (applied, dropped). Commits."""
    from . import stockrules

    applied = dropped = 0
    for d in decisions:
        try:
            run = session.get(StockSubscription, d.subscription_id)
            if run is None:
                dropped += 1
                continue
            with accounts.account_lock(lock_key(account_of(run))):  # nothing is read for the check before
                session.refresh(run)
                w = _taken_window(session, run, d, now)
                if w is None:
                    session.rollback()
                    dropped += 1
                    continue
                run.state, run.last_session = dict(d.state), w.today
                session.flush()
                why = None
                try:
                    if is_rule(run) and d.actions:
                        why = rule_why(run_name(run), d.actions)
                        stockrules.decided(session, run, d.actions, w, now)
                    elif not is_rule(run) and d.targets is not None and d.reason:
                        why = d.reason
                        _decided(session, run, d.targets, d.reason, w, now)
                except NotPlanned as e:
                    log.warning("stock %s %s: decision not planned (%s), dropped", _word(run), d.subscription_id, e)
                    session.rollback()  # neither its state nor the session is kept
                    dropped += 1
                    if e.message and why:
                        _not_planned_note(session, run, why, e.message, w, now)
                        session.commit()
                    continue
                session.commit()
            applied += 1
        except Exception:  # one run failing must not stop the others
            log.exception("decision for stock mix %s failed", d.subscription_id)
            session.rollback()
    return applied, dropped


def _plan(session: Session, run: StockSubscription, targets: Mapping[str, float],
          now: datetime) -> list[dict[str, Any]] | None:
    """The legs that take the run's book to `targets` at live prices (stock_mix.plan_legs): sells by shares (the
    book's, never more than the account holds), then buys in dollars. None when a price or the account can't be
    read; 503 broker_signin when the run's own account needs a new sign-in (never another account)."""
    svc = get_stocks()
    b = book(session, run)
    key = account_of(run)
    broker = stocks.broker_at(session, run.owner, run.user_key)
    try:
        h = svc.holdings(key, broker, now)
    except BrokerError:
        return None
    shares = _capped(b, _held_on(key, h))
    symbols = sorted({s for s, t in targets.items() if t > 0} | set(shares))
    quotes = _quotes(symbols, now)
    if any(s not in quotes for s in symbols):
        return None
    legs = sm.plan_legs(targets, {s: float(q) for s, q in shares.items()},
                        {s: float(quotes[s].price) for s in symbols}, float(max(b.cash, Decimal(0))))
    return [{"symbol": leg.symbol, "side": leg.side, "usdCents": to_cents(leg.usd),
             "qty": _qty_text(leg.qty) if leg.qty is not None else None, "orderId": new_id(), "phase": leg.side,
             "all": leg.side == "sell" and targets.get(leg.symbol, 0.0) <= 0, "status": None, "reason": None}
            for leg in legs]


def _auto_blocked(session: Session, user_key: str, now: datetime) -> str | None:
    """Why an Auto-trade rebalance waits for an OK instead, or None."""
    if _permission(session, user_key, now) is None:
        return "Auto-trade needs the auto-trading permission, so this waits for your OK."
    return None


def _decided(session: Session, run: StockSubscription, targets: Mapping[str, float], why: str, w: Window,
             now: datetime) -> StockRebalance | None:
    allowed = set(_settings_symbols(run.settings)) | ({sm.TBILL} if run.settings.get("protectPct") else set())
    wanted = {s: float(t) for s, t in targets.items() if s in allowed}
    try:
        legs = _plan(session, run, wanted, now)
    except ApiError as e:  # its own account needs a new sign-in (never another account)
        raise NotPlanned(e.message) from None
    if legs is None:
        raise NotPlanned()
    if not legs:
        return None
    return open_rebalance(session, run, legs, why, wanted, w, now)


def open_rebalance(session: Session, run: StockSubscription, legs: list[dict[str, Any]], why: str,
                   targets: Mapping[str, float], w: Window, now: datetime) -> StockRebalance:
    """Raises a run's rebalance (a stock rule's trade): placed at once on Auto-trade with what it needs, else waiting
    for the customer's OK until the window's end, with Activity and an inbox message. Does not commit (placing
    does, as it sends); hold the account's lock."""
    rb = StockRebalance(id=new_id(), subscription_id=run.id, user_key=run.user_key, created_at=now, expires_at=w.end,
                        why=why, targets=dict(targets), legs=legs, mode=run.mode, status="waiting")
    session.add(rb)
    if run.mode == "auto":
        note = _auto_blocked(session, run.user_key, now)
        if note is None:
            rb.status, rb.decided_at = "placing", now
            session.flush()
            _advance(session, run, rb, now)
            return rb
        rb.mode, rb.status_reason = "approve", note
    name, verb = run_name(run), _verb(run)
    ledger.add_entry(session, user_key=run.user_key, kind="approval_created", now=now,
                     title=f"Asked for your OK: {name} wants to {verb}", why=why, ref_id=rb.id,
                     detail=f"{_legs_text(legs)}. It can be approved until {_et(w.end)} ET today.")
    money = " with real money" if run.owner == realmoney.OWNER else ""
    ledger.add_inbox(session, user_key=run.user_key, kind="approval_waiting", now=now,
                     title=f"{name} wants to {verb}{money}", body=f"{why} Approve by {_et(w.end)} ET today.",
                     dedupe_key=ledger.approval_message_key(rb.id))
    return rb


def _not_planned_note(session: Session, run: StockSubscription, why: str, message: str, w: Window,
                      now: datetime) -> None:
    """Tells the customer, once a session, that the run couldn't rebalance (a rule: trade) and why ("Sign in to
    Alpaca again in Account."). Does not commit."""
    name = run_name(run)
    verb = _verb(run)
    if ledger.add_inbox(session, user_key=run.user_key, kind="blocked", now=now, title=f"{name} couldn't {verb}",
                        body=f"{why} {message} Nothing was traded; it tries again after that.",
                        dedupe_key=f"stockmix-not-planned:{run.id}:{w.today}") is None:
        return
    ledger.add_entry(session, user_key=run.user_key, kind="blocked", now=now, title=f"Not traded: {name} {verb}",
                     detail=f"{message} Nothing was traded; {name} tries again after that.", why=why, ref_id=run.id)


def _legs_text(legs: Sequence[Mapping[str, Any]]) -> str:
    return "; ".join(f"{leg['side'].capitalize()} about {_m(leg['usdCents'])} of {leg['symbol']}" for leg in legs)


def _order_note(legs: Sequence[Mapping[str, Any]]) -> str:
    """" Sells go first; buys follow when they fill." for a trade that both sells and buys; "" otherwise."""
    sides = {leg["side"] for leg in legs}
    return " Sells go first; buys follow when they fill." if sides == {"sell", "buy"} else ""


# --- approving, skipping, expiring ---

DONE_TEXT = {"placing": "Already approved.", "done": "Already approved.", "skipped": "This {verb} was skipped.",
             "failed": "This {verb} couldn't be made."}


def _expired_text(run: StockSubscription, rb: StockRebalance) -> str:
    if is_rule(run):
        return f"This trade expired at {_et(rb.expires_at)} ET. The rule {LOOKS_AGAIN}"
    return f"This rebalance expired at {_et(rb.expires_at)} ET. The mix {ASK_AGAIN}"


def _own_waiting(session: Session, user_key: str, rb_id: str) -> tuple[StockRebalance, StockSubscription]:
    rb = session.get(StockRebalance, rb_id, populate_existing=True)
    run = session.get(StockSubscription, rb.subscription_id) if rb is not None else None
    if rb is None or run is None or rb.user_key != user_key:
        raise not_found("We couldn't find that rebalance.")
    if rb.status != "waiting":
        said = (_expired_text(run, rb) if rb.status == "expired" else rb.status_reason if rb.status == "skipped"
                else None)
        done = DONE_TEXT.get(rb.status, "This {verb} was handled.").format(verb=_verb(run))
        raise bad_request(f"already_{rb.status}", said or done)
    return rb, run


def _lock_of(session: Session, user_key: str, rb_id: str) -> str:
    rb = session.get(StockRebalance, rb_id)
    run = session.get(StockSubscription, rb.subscription_id) if rb is not None else None
    if rb is None or run is None or rb.user_key != user_key:
        raise not_found("We couldn't find that rebalance.")
    return lock_key(account_of(run))


def approve(session: Session, user: User, rb_id: str, now: datetime) -> StockRebalance:
    """Places a waiting rebalance, planned again at today's prices against the book now (sells first). Commits."""
    with accounts.account_lock(_lock_of(session, user.key, rb_id)):
        rb, run = _own_waiting(session, user.key, rb_id)
        session.refresh(run)
        session.refresh(user)
        verb = _verb(run)
        if now >= rb.expires_at:
            _expire(session, run, rb, now)
            session.commit()
            raise bad_request("expired", _expired_text(run, rb))
        if kill_switch_on(session):
            raise bad_request("kill_switch", f"{KILL} Nothing was traded.")
        if strategy_halted(session, run.mix):
            raise bad_request("strategy_halted", _halted(run))
        if user.paused:
            raise bad_request("paused", f"Trading is paused. Resume in Account first, or skip this {verb}.")
        if run.status != "active":
            raise bad_request("paused", f"{run_name(run)} is paused. Resume it first, or skip this {verb}.")
        if is_rule(run):  # never planned again: each leg is sized when it is sent (_send_phase)
            legs: list[dict[str, Any]] | None = [dict(leg) for leg in rb.legs]
        else:
            legs = _plan(session, run, rb.targets, now)
        if legs is None:
            raise ApiError(503, "broker_unavailable", "Prices or the stock account can't be reached right now. Try "
                                                      "again in a minute.")
        rb.legs, rb.status, rb.decided_at = legs, "placing", now
        nothing = "Nothing to trade any more" + ("." if is_rule(run) else ": the mix is back on its mix.")
        ledger.close_approval_message(session, rb.id, "approved")
        ledger.add_entry(session, user_key=user.key, kind="approval_approved", now=now,
                         title=f"You approved: {run_name(run)} {verb}", why=rb.why, ref_id=rb.id,
                         detail=f"{_legs_text(legs)}.{_order_note(legs)}" if legs else nothing)
        if not legs:
            rb.status, rb.status_reason = "done", nothing
        session.commit()
        if legs:
            _advance(session, run, rb, now)
            session.commit()
    return rb


def skip(session: Session, user: User, rb_id: str, now: datetime) -> StockRebalance:
    """Records that the customer skipped a waiting rebalance. Commits."""
    with accounts.account_lock(_lock_of(session, user.key, rb_id)):
        rb, run = _own_waiting(session, user.key, rb_id)
        name = run_name(run)
        rb.status, rb.decided_at, rb.status_reason = "skipped", now, "You skipped it."
        ledger.close_approval_message(session, rb.id, "skipped")
        ledger.add_entry(session, user_key=user.key, kind="approval_skipped", now=now,
                         title=f"You skipped: {name} {_verb(run)}", why=rb.why, ref_id=rb.id,
                         detail=f"Nothing was traded. {_again(run, name)}")
        session.commit()
    return rb


def _expire(session: Session, run: StockSubscription, rb: StockRebalance, now: datetime) -> None:
    name, verb = run_name(run), _verb(run)
    rb.status, rb.decided_at, rb.status_reason = "expired", now, _expired_text(run, rb)
    ledger.close_approval_message(session, rb.id, "expired")
    ledger.add_entry(session, user_key=run.user_key, kind="approval_expired", now=now,
                     title=f"Expired: {name} {verb}", why=rb.why, ref_id=rb.id,
                     detail=f"It wasn't approved by {_et(rb.expires_at)} ET, so nothing was traded.")
    ledger.add_inbox(session, user_key=run.user_key, kind="approval_expired", now=now,
                     title=f"{name}'s {verb} expired",
                     body=f"It wasn't approved by {_et(rb.expires_at)} ET, so nothing was traded. {_again(run, name)}")


# --- placing the legs ---

def _orders_of(session: Session, rb: StockRebalance) -> dict[str, StockOrder]:
    ids = [leg["orderId"] for leg in rb.legs]
    return {o.id: o for o in session.scalars(select(StockOrder).where(StockOrder.id.in_(ids)))} if ids else {}


def _unsent(leg: Mapping[str, Any], orders: Mapping[str, StockOrder]) -> bool:
    """Never sent: no order row (a row is committed before the broker is asked, so this leg never reached it)."""
    return leg.get("status") is None and leg["orderId"] not in orders


def _over(leg: Mapping[str, Any], orders: Mapping[str, StockOrder]) -> bool:
    o = orders.get(leg["orderId"])
    return leg.get("status") in ("refused", "skipped") or (o is not None and o.status in NOT_OPEN)


def _advance(session: Session, run: StockSubscription, rb: StockRebalance, now: datetime) -> None:
    """Sends what can go now: the sells, then the buys once every sell is final (filled, cancelled or refused), so
    their cash is really there. Ends the rebalance once every leg is over. A leg with an order row is never sent
    again, whatever its answer was: a lost one is matched back by sync_orders. Commits as it sends."""
    legs = [dict(leg) for leg in rb.legs]
    _send_phase(session, run, rb, legs, "sell", now)
    orders = _orders_of(session, rb)
    if all(_over(leg, orders) for leg in legs if leg["phase"] == "sell"):
        _send_phase(session, run, rb, legs, "buy", now)
        orders = _orders_of(session, rb)
    if all(_over(leg, orders) for leg in legs):
        _finish(session, run, rb, legs, orders)


def _save(rb: StockRebalance, legs: list[dict[str, Any]]) -> None:
    rb.legs = [dict(leg) for leg in legs]  # a new list, so the JSON column is written


def _send_phase(session: Session, run: StockSubscription, rb: StockRebalance, legs: list[dict[str, Any]],
                phase: str, now: datetime) -> None:
    orders = _orders_of(session, rb)
    todo = [leg for leg in legs if leg["phase"] == phase and _unsent(leg, orders)]
    if not todo:
        return
    svc = get_stocks()
    key = account_of(run)
    try:
        broker = stocks.broker_at(session, run.owner, run.user_key)
        h = svc.holdings(key, broker, now, fresh=True)
    except ApiError as e:  # stocks off, or your own account needs a new sign-in: never another account
        for leg in todo:
            _refuse(session, run, rb, leg, e.message, now)
        _save(rb, legs)
        return
    except BrokerError:
        return  # not sent: the job tries again
    b = book(session, run)
    quotes = _quotes([leg["symbol"] for leg in todo], now)
    if phase == "sell":
        if run.mix in SELLS_YOURS:  # Take profit and Trailing stop: their percent of your own free shares now
            from . import stockrules

            shares = stockrules.your_qty(session, run, h)
        else:  # the book's shares, never more than the account holds (a rule's: the lots it named, at most)
            shares = _capped(b, _held_on(key, h))
        for leg in todo:
            have = shares.get(leg["symbol"], Decimal(0))
            if leg.get("pct") is not None:
                pct = Decimal(str(leg["pct"]))
                qty = have if pct >= 100 else (have * pct / 100).quantize(BILLIONTH, ROUND_DOWN)
            else:
                qty = have if leg.get("all") else min(Decimal(leg["qty"]), have)
            q = quotes.get(leg["symbol"])
            planned = Decimal(leg["qty"])
            price = q.price if q is not None else (Decimal(leg["usdCents"]) / 100 / planned if planned else 0)
            leg["qty"], leg["usdCents"] = _qty_text(qty), to_cents(qty * price)
    else:
        cash = max(b.cash, Decimal(0))
        room = min(cash, max(free_cash(session, key, h.account.cash).free + cash, Decimal(0)))
        total = sum(leg["usdCents"] for leg in todo)
        if total > room * 100:
            for leg in todo:
                leg["usdCents"] = int(Decimal(leg["usdCents"]) * room * 100 / total)
    for leg in todo:
        if leg["usdCents"] < MIN_ORDER_CENTS or (leg["side"] == "sell" and Decimal(leg["qty"]) <= 0):
            leg["status"], leg["reason"] = "skipped", "Less than $1 to trade, so it was left out."
            continue
        refusal = _refusal(session, run, rb, leg, now)
        if refusal is not None:
            _refuse(session, run, rb, leg, refusal, now)
            continue
        _save(rb, legs)
        sell_qty = Decimal(leg["qty"]) if leg["side"] == "sell" else None
        try:
            order, sent = stocks.send(session, run.user_key, run.owner, broker, leg["symbol"], leg["side"],
                                      leg["usdCents"], sell_qty, now, order_id=leg["orderId"], mix=(run.id, rb.id))
        except BrokerError:  # lost ("unknown": matched back later) or refused ("rejected", with its Activity)
            continue
        stocks.record(session, order, sent, now)
        session.commit()
    _save(rb, legs)


def _auto_today_cents(session: Session, user_key: str, now: datetime) -> int:
    """Auto-trade's dollars today (UTC), crypto and stock mixes, for the permission's daily cap."""
    from .trading.execute import traded_today_cents

    day = datetime.combine(now.date(), time(0), now.tzinfo)
    mixes = session.scalar(select(func.coalesce(func.sum(StockOrder.usd_cents), 0))
                           .join(StockMixOrder, StockMixOrder.order_id == StockOrder.id)
                           .join(StockRebalance, StockRebalance.id == StockMixOrder.rebalance_id)
                           .where(StockOrder.user_key == user_key, StockOrder.at >= day,
                                  StockOrder.status.not_in(("rejected", "failed")), StockRebalance.mode == "auto"))
    return traded_today_cents(session, user_key, now, mode="auto") + int(mixes or 0)


def _refusal(session: Session, run: StockSubscription, rb: StockRebalance, leg: Mapping[str, Any],
             now: datetime) -> str | None:
    """Why a leg can't be sent now, or None: the platform's switches, pauses, your access (buys), your limits, and
    for Auto-trade the permission and its caps. The holding cap and one trade a day are for hand orders only."""
    from .trading.execute import traded_today_cents

    if kill_switch_on(session):
        return f"{KILL}"
    if strategy_halted(session, run.mix):
        return _halted(run)
    user = session.get(User, run.user_key)
    if user is None or user.paused:
        return "You paused everything."
    if run.status != "active":
        return f"The {_word(run)} was {'paused' if run.status == 'paused' else 'stopped'}."
    try:
        asset = get_stocks().asset(leg["symbol"], now)
    except BrokerError:
        asset = None
    if asset is None:
        return f"{leg['symbol']} can't be traded here."
    if leg["side"] == "buy":
        try:
            stocklevels.check_locked(stocklevels.get_profile(session, run.user_key), asset, "buy", now)
        except ApiError as e:
            return e.message
    cents = int(leg["usdCents"])
    if user.max_per_trade_cents is not None and cents > user.max_per_trade_cents:
        return f"It's over your limit of {_m(user.max_per_trade_cents)} per trade."
    if user.max_per_day_cents is not None:
        today = traded_today_cents(session, user.key, now)
        if today + cents > user.max_per_day_cents:
            return f"It would go past your limit of {_m(user.max_per_day_cents)} a day ({_m(today)} traded today)."
    if rb.mode == "auto":
        p = _permission(session, user.key, now)
        if p is None:
            return "Auto-trade needs the auto-trading permission."
        if p.max_per_trade_cents is not None and cents > p.max_per_trade_cents:
            return f"It's over the auto-trading permission's cap of {_m(p.max_per_trade_cents)} a trade."
        if p.max_per_day_cents is not None and _auto_today_cents(session, user.key, now) + cents > p.max_per_day_cents:
            return f"It would go past the auto-trading permission's cap of {_m(p.max_per_day_cents)} a day."
    return None


def _leg_note(run: StockSubscription, rb: StockRebalance, leg: Mapping[str, Any] | None) -> tuple[str, str]:
    """A leg's Activity line and why: "Steady mix: monthly rebalance." and the decision's why; for a stock rule's,
    "Buy the SPY dip: stop-loss." and that action's own why."""
    name = run_name(run)
    if is_rule(run) and leg is not None and leg.get("label"):
        return f"{name}: {leg['label']}.", rule_why(name, [leg])
    return f"{name}: {short_why(rb.why) if not is_rule(run) else 'trade'}.", rb.why


def _refuse(session: Session, run: StockSubscription, rb: StockRebalance, leg: dict[str, Any], reason: str,
            now: datetime) -> None:
    leg["status"], leg["reason"] = "refused", reason
    line, why = _leg_note(run, rb, leg)
    ledger.add_entry(session, user_key=run.user_key, kind="blocked", now=now,
                     title=f"Not traded: {leg['side']} about {_m(leg['usdCents'])} of {leg['symbol']}",
                     detail=f"{reason} {line}", why=why, ref_id=rb.id, amount_cents=int(leg["usdCents"]))


def _finish(session: Session, run: StockSubscription, rb: StockRebalance, legs: list[dict[str, Any]],
            orders: Mapping[str, StockOrder]) -> None:
    """Done when anything traded or nothing went wrong; failed when nothing traded and a leg was stopped."""
    missed = []
    for leg in legs:
        o = orders.get(leg["orderId"])
        if leg.get("status") == "refused":
            missed.append(leg.get("reason") or "")
        elif o is not None and not (o.filled_qty or 0) > 0 and o.status != "filled":
            missed.append("It never reached the broker." if o.status == "failed" else f"The broker {o.status} it.")
    traded = any((o := orders.get(leg["orderId"])) is not None and (o.filled_qty or 0) > 0 for leg in legs)
    rb.status = "done" if traded or not missed else "failed"
    if missed:
        n = len(missed)
        rb.status_reason = (f"{n} of its {len(legs)} trades {'was' if n == 1 else 'were'} not made: "
                            f"{missed[0]}").strip()
    _save(rb, legs)


def order_note(session: Session, order_id: str) -> tuple[str, str] | None:
    """For a stock mix's order: its Activity line ("Steady mix: monthly rebalance.") and the decision's why; for a
    stock rule's, its leg's ("Buy the SPY dip: dip buy.")."""
    link = session.get(StockMixOrder, order_id)
    if link is None:
        return None
    rb = session.get(StockRebalance, link.rebalance_id)
    run = session.get(StockSubscription, link.subscription_id)
    if rb is None or run is None:
        return None
    return _leg_note(run, rb, next((leg for leg in rb.legs if leg.get("orderId") == order_id), None))


# --- the jobs ---

def run_rebalances(session: Session, now: datetime) -> None:
    """Job (15 s): expires waiting rebalances at the window's end, and moves the ones being placed along: their
    orders as the broker has them, then the buys once the sells are final, then done."""
    if not get_stocks().on:
        return
    due = session.scalars(select(StockRebalance).where(StockRebalance.status.in_(OPEN)))
    for rb_id, run_id in [(rb.id, rb.subscription_id) for rb in due]:
        run = session.get(StockSubscription, run_id)
        if run is None:
            continue
        try:
            with accounts.account_lock(lock_key(account_of(run))):
                rb = session.get(StockRebalance, rb_id, populate_existing=True)
                session.refresh(run)
                if rb is None:
                    continue
                if rb.status == "waiting" and now >= rb.expires_at:
                    _expire(session, run, rb, now)
                elif rb.status == "placing":
                    stocks.sync_orders(session, now, rb.user_key)
                    _advance(session, run, rb, now)
                session.commit()
        except Exception:  # one rebalance failing must not stop the others
            log.exception("stock rebalance %s failed", rb_id)
            session.rollback()


def check_mixes(session: Session, now: datetime) -> None:
    """Job (300 s), per paper account under its lock: trims books the account no longer covers (shares traded
    outside Osprey), then pauses a run that fell past its loss limit from its high. Nothing is ever sold."""
    if not get_stocks().on:
        return
    keys = sorted({account_of(r) for r in session.scalars(select(StockSubscription).where(
        StockSubscription.status.in_(LIVE)))})
    for key in keys:
        try:
            with accounts.account_lock(lock_key(key)):
                _reconcile(session, key, now)
                _loss_limits(session, key, now)
                session.commit()
        except Exception:
            log.exception("stock mix checks for a %s stock account failed", stocks.split_key(key)[0])  # no user key
            session.rollback()


def _reconcile(session: Session, key: str, now: datetime) -> None:
    runs = runs_on(session, key)
    if not runs:
        return
    owner, user_key = stocks.split_key(key)
    try:
        h = get_stocks().holdings(key, stocks.broker_at(session, owner, user_key or runs[0].user_key), now,
                                  fresh=True)
    except (ApiError, BrokerError):
        return
    held = _held_on(key, h)
    account = "Your real-money account" if owner == realmoney.OWNER else "The paper account"
    busy = set(session.scalars(_orders_on(key).with_only_columns(StockOrder.symbol)
                               .where(StockOrder.status.not_in(NOT_OPEN))))  # a fill may not be copied yet
    books = [(r, book(session, r)) for r in runs]
    symbols = {s for _, b in books for s, q in b.shares.items() if q > 0} - busy
    for sym in sorted(symbols):
        total = sum((max(b.shares.get(sym, Decimal(0)), Decimal(0)) for _, b in books), Decimal(0))
        short = total - held.get(sym, Decimal(0))
        if short < BILLIONTH:
            continue
        for run, b in books:
            mine = max(b.shares.get(sym, Decimal(0)), Decimal(0))
            if mine <= 0:
                continue
            cut = min(mine, (short * mine / total).quantize(BILLIONTH, ROUND_UP))
            adjust = dict(run.adjust or {})
            adjust[sym] = str(Decimal(str(adjust.get(sym, "0"))) - cut)
            run.adjust = adjust
            name = run_name(run)
            ledger.add_entry(session, user_key=run.user_key, kind="subscription_changed", now=now,
                             title=f"{name}: book trimmed", ref_id=run.id,
                             detail=f"{account} held {stocks.shares_text(short)} {sym} fewer than the books "
                                    f"of its stock mixes and rules (traded outside Osprey), so {name}'s book now holds "
                                    f"{stocks.shares_text(cut)} {sym} less.")


def _loss_limits(session: Session, key: str, now: datetime) -> None:
    runs = [r for r in runs_on(session, key) if r.status == "active" and not is_rule(r)]  # a rule has stop-losses
    books = {r.id: book(session, r) for r in runs}
    quotes = _quotes(sorted({s for b in books.values() for s, q in b.shares.items() if q > 0}), now)
    prices = {s: q.price for s, q in quotes.items()}
    for run in runs:
        v = books[run.id].value(prices)
        if v is None:
            continue
        value = to_cents(v)
        peak = run.peak_cents = max(run.peak_cents, value)
        fell = Decimal(peak - value) / peak * 100 if peak > 0 else Decimal(0)
        if fell < Decimal(str(run.loss_limit_pct)):
            continue
        name = run_name(run)
        run.status, run.paused_reason = "paused", "loss_limit"
        _skip_open(session, run, now, "Skipped: the mix paused at its loss limit.")
        text = (f"It fell {_pct(fell)} from its high ({_m(peak)} to {_m(value)}), past its loss limit of "
                f"{_pct(run.loss_limit_pct)}. Nothing was sold.")
        ledger.add_entry(session, user_key=run.user_key, kind="subscription_changed", now=now,
                         title=f"{name} paused: loss limit reached", detail=text, ref_id=run.id)
        ledger.add_inbox(session, user_key=run.user_key, kind="loss_limit", now=now,
                         title=f"{name} paused: it fell {_pct(fell)} from its high",
                         body=f"{text} Resume it in Strategies when you're ready.")


scheduler.register("stock_mixes", 15, run_rebalances)
scheduler.register("stock_mix_checks", 300, check_mixes)
