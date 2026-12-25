"""Stock rules (docs/stocks-plan.md section 7, step 5): the customer's own rules on stocks and funds, checked once a
day on daily closes (osprey_strategies.stock_rules: the templates, validate, lots and decide).

A rule is a run in stock_subscriptions, with `mix` "rule:<template>" (stockmix.RULE_PREFIX) and `settings`
{template, symbols, params, name, since}, so everything step 4 built for runs covers it: books from fills, free cash,
the account lock, pausing, stopping, the kill switch and the admin halt (halted:rule:<template>).

- A rule that buys (Buy the dip, Price drop, Buy at a price) keeps its own book, like a mix: its money
  (`allocation_cents`, at least $100) is kept from free stock cash when it starts, it buys only with that cash, and
  what it buys stays in its book. Hand orders, mixes and other rules can't spend or sell it.
- Take profit and Trailing stop (stockmix.SELLS_YOURS) keep no book (allocation 0): they sell only your own free
  shares (yours()), and their orders count as yours (stocklevels.hand_orders).

Settings are fixed once a rule starts: change pauses it, switches its mode or moves its money (stockmix.update),
Delete stops it (stockmix.stop) and sells nothing. A rule starts only after Test it first ran for exactly its settings
and money (stocktests.request_rule); money moved later needs no new test.

Once a session, in the trading window, a rule is on engine-stocks' work list (job: its facts and rev), which decides
it on daily closes with stock_rules.decide() and posts its actions; decided() turns them into one trade (a
StockRebalance, sells first), placed through step 4's Approve each trade or Auto-trade. Each leg is sized when it is
sent, under the account's lock: a rule that buys sells at most its book's shares (the lots it named) and buys with
at most its own cash; Take profit and Trailing stop sell their percent of your own free shares then (your_qty).

PLACEHOLDERS (data, never wording in the app): at most 20 live rules a customer; every range in stock_rules.
"""

import hashlib
import json
import logging
from collections.abc import Mapping, Sequence
from datetime import datetime
from decimal import ROUND_DOWN, Decimal
from typing import Any

from osprey_strategies import stock_rules as sr
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from sqlalchemy.sql import Select

from . import accounts, ledger, realmoney, stocklevels, stockmix, stocks
from .broker import BrokerError
from .db import new_id
from .errors import ApiError, bad_request, not_found
from .models import (
    BrokerConnection,
    StockMixOrder,
    StockOrder,
    StockRebalance,
    StockSubscription,
    StockTest,
    User,
    iso,
    strategy_halted,
)
from .money import MIN_ORDER_CENTS, to_cents, usd
from .stockmix import LIVE, MODES, NOT_OPEN, RULE_PREFIX, SELLS_YOURS, NotPlanned, Window, is_rule
from .stocks import BILLIONTH, NEW_YORK, OWNER_NAME, cache_key, get_stocks, lock_key

log = logging.getLogger(__name__)

MAX_LIVE = 20  # placeholder: live (active or paused) stock rules a customer may have
NAME_MAX = 60
HALTED = stockmix.RULE_HALTED
TEST_NEEDED = "Test it first: run the test for these exact settings before you start."


def template_of(run: StockSubscription) -> sr.Template:
    return sr.TEMPLATES[run.mix.removeprefix(RULE_PREFIX)]


def rule_of(run: StockSubscription) -> dict[str, Any]:
    """What stock_rules.decide() is given as `rule`: {template, symbols, params, since}."""
    s = run.settings
    return {"template": s["template"], "symbols": list(s["symbols"]), "params": dict(s["params"]),
            "since": s["since"]}


def _m(cents: int) -> str:
    return f"${cents / 100:,.2f}"


def _day(t: datetime) -> str:
    """The New York date of a moment (a fill's day is its order's)."""
    return t.astimezone(NEW_YORK).date().isoformat()


# --- start, change, stop ---

def _same_settings(a: Mapping[str, Any] | None, b: Mapping[str, Any]) -> bool:
    try:
        return sr.validate(a) == b
    except ValueError:
        return False


def _check_test(session: Session, user_key: str, full: Mapping[str, Any], test_id: str | None) -> None:
    """A rule starts only after Test it first ran (done, or failed: a data gap never blocks) for exactly these
    settings and money."""
    t = session.get(StockTest, test_id) if test_id else None
    if (t is None or t.user_key != user_key or t.status not in ("done", "failed")
            or not _same_settings((t.settings or {}).get("rule"), full)):
        raise bad_request("test_needed", TEST_NEEDED)


def _live_count(session: Session, user_key: str) -> int:
    return int(session.scalar(select(func.count()).select_from(StockSubscription).where(
        StockSubscription.user_key == user_key, StockSubscription.status.in_(LIVE),
        StockSubscription.mix.startswith(RULE_PREFIX))) or 0)


def start(session: Session, user: User, now: datetime, *, settings: Mapping[str, Any], name: str | None, mode: str,
          test_id: str | None, real_money: bool | None = None) -> StockSubscription:
    """Starts a rule from its StockRuleSettings ({template, symbols, params, allocationUsd}), on the stock account new
    things go to now (stocks.broker_for; `real_money`: realmoney.check_choice). A rule that buys keeps its money from
    the account's free stock cash, checked under the account's lock. Raises 400 with the customer's text
    (bad_settings, strategy_halted, locked, mode_not_allowed, permission_needed, test_needed, too_many_rules,
    not_enough_cash, real_money_cap: realmoney.check_start), 409 real_money_changed and 503 (stocks_off, broker_signin,
    broker_unavailable, real_money_off). Commits."""
    svc = get_stocks()
    if not svc.on:
        raise ApiError(503, "stocks_off", stocks.OFF)
    try:
        full = sr.validate(settings, can_trade=lambda s: svc.asset(s, now) is not None)
    except ValueError as e:
        raise bad_request("bad_settings", str(e)) from None
    spec = sr.TEMPLATES[full["template"]]
    mix = f"{RULE_PREFIX}{spec.key}"
    if strategy_halted(session, mix):
        raise bad_request("strategy_halted", HALTED)
    if spec.buys:  # sells are never locked: Take profit and Trailing stop may watch any symbol
        profile = stocklevels.get_profile(session, user.key)
        for sym in full["symbols"]:
            asset = svc.asset(sym, now)
            if asset is None:
                raise bad_request("bad_settings", f"{sym} can't be traded here.")
            stocklevels.check_locked(profile, asset, "buy", now)  # your access: funds only on Training wheels
    stockmix._check_mode(session, user.key, mode, now)
    _check_test(session, user.key, full, test_id)
    label = " ".join((name or "").split())[:NAME_MAX] or sr.default_name(full)
    cents = to_cents(Decimal(str(full["allocationUsd"])))
    owner, broker = stocks.broker_for(session, user.key)  # 503 broker_signin
    realmoney.check_choice(session, user.key, owner, real_money)
    key = cache_key(owner, user.key)
    w = stockmix.window(now)
    # Made while the market is open: its first look is the next session's, on today's close, never on a close from
    # before it was made (a price picked below today's would buy at once at today's higher price).
    first = w.today if w is not None and w.is_open else None
    with accounts.account_lock(lock_key(key)):
        broker = stocks.broker_at(session, owner, user.key)  # again, under the lock: real money may have just gone off
        if _live_count(session, user.key) >= MAX_LIVE:
            raise bad_request("too_many_rules", f"You can have up to {MAX_LIVE} stock rules. Delete one to make "
                                                "another.")
        if spec.buys and owner == realmoney.OWNER:  # its amount a buy, and its money, within the caps
            realmoney.check_start(session, user.key, broker, cents, buy_cents(full["params"], cents), "rule", now)
        if spec.buys:
            try:
                h = svc.holdings(key, broker, now, fresh=True)
            except BrokerError as e:
                raise ApiError(503, "broker_unavailable", e.message) from None
            free = stockmix.free_cash(session, key, h.account.cash)
            if cents > to_cents(max(free.free, Decimal(0))):
                raise bad_request("not_enough_cash", f"You have {_m(to_cents(max(free.free, Decimal(0))))} of stock "
                                                     "cash free, so this rule wasn't started.")
        stored = {"template": full["template"], "symbols": full["symbols"], "params": full["params"],
                  "name": label, "since": _day(now)}
        run = StockSubscription(id=new_id(), user_key=user.key, mix=mix, version=1, owner=owner, mode=mode,
                                allocation_cents=cents, settings=stored, state={}, adjust={}, status="active",
                                loss_limit_pct=100.0, peak_cents=cents, test_id=test_id, created_at=now,
                                last_session=first)
        session.add(run)
        where = f"{MODES[mode]}, in {OWNER_NAME[owner]}."
        detail = (f"{_m(cents)} kept for it from your stock cash. {where}" if spec.buys else
                  f"It sells only your own shares. {where}")
        ledger.add_entry(session, user_key=user.key, kind="subscription_started", now=now,
                         title=f"Started rule {label}", detail=detail, amount_cents=cents if spec.buys else None,
                         ref_id=run.id)
        session.commit()
    return run


def update(session: Session, user: User, run: StockSubscription, now: datetime, *, paused: bool | None = None,
           mode: str | None = None, allocation_cents: int | None = None) -> None:
    """Pause (a waiting trade is skipped), resume, switch mode, or add or take out money. Settings never change. A
    paused real-money rule always resumes, even when its amount a buy is now over a lowered cap a trade: its stop-loss
    and take-profit sells must keep protecting shares it holds; its buys over the cap are refused at send
    (stocks.send). Commits."""
    stockmix.update(session, user, run, now, paused=paused, mode=mode, allocation_cents=allocation_cents)


def buy_cents(params: Mapping[str, Any], allocation_cents: int) -> int:
    """The most one buy of a rule that buys spends: its Amount, or for Buy the dip its Each buy % of its money."""
    if "usd" in params:
        return to_cents(Decimal(str(params["usd"])))
    return to_cents(Decimal(allocation_cents) * Decimal(str(params.get("buyPctOfCash", 100))) / 10000)


def stop(session: Session, user: User, run: StockSubscription, now: datetime) -> None:
    """Delete: the rule stops for good and nothing is sold. A rule that buys leaves its cash and shares to you."""
    stockmix.stop(session, user, run, now)


def list_rules(session: Session, user_key: str) -> list[StockSubscription]:
    """Active and paused rules (newest first), then the last 10 stopped."""
    return stockmix.list_runs(session, user_key, rules=True)


def get_rule(session: Session, user_key: str, rule_id: str) -> StockSubscription:
    run = session.get(StockSubscription, rule_id)
    if run is None or run.user_key != user_key or not is_rule(run):
        raise not_found("We couldn't find that stock rule.")
    return run


# --- what decide() is given: fills, the book, your shares ---

def fills(session: Session, run: StockSubscription) -> list[dict[str, Any]]:
    """The rule's own filled orders (a part fill too), oldest first, as stock_rules Fills: {id (the order's), symbol,
    side, qty, price (the fill's average), day (the New York date of the order), lots? (the buy ids a sell named),
    ref? ([day, close] a buy was decided on)}; lots and ref come from the rebalance leg that sent the order."""
    legs = {leg["orderId"]: leg for rb in session.scalars(select(StockRebalance).where(
        StockRebalance.subscription_id == run.id)) for leg in rb.legs}
    rows = session.scalars(select(StockOrder).join(StockMixOrder, StockMixOrder.order_id == StockOrder.id)
                           .where(StockMixOrder.subscription_id == run.id).order_by(StockOrder.at, StockOrder.id))
    out = []
    for o in rows:
        if not (o.filled_qty or 0) > 0 or not (o.filled_price or 0) > 0:
            continue
        f: dict[str, Any] = {"id": o.id, "symbol": o.symbol, "side": o.side, "qty": float(o.filled_qty or 0),
                             "price": float(o.filled_price or 0), "day": _day(o.at)}
        leg = legs.get(o.id) or {}
        if leg.get("lots"):
            f["lots"] = [str(i) for i in leg["lots"]]
        if leg.get("ref"):
            f["ref"] = [str(leg["ref"][0]), float(leg["ref"][1])]
        out.append(f)
    return out


def _booked() -> Select[str]:
    """The orders of runs that keep a book now (live stock mixes and rules that buy): never yours."""
    return (select(StockMixOrder.order_id)
            .join(StockSubscription, StockSubscription.id == StockMixOrder.subscription_id)
            .where(StockSubscription.status.in_(LIVE), StockSubscription.mix.not_in(SELLS_YOURS)))


def yours(session: Session, run: StockSubscription, h: stocks.Holdings) -> dict[str, dict[str, Any]]:
    """{SYM: {qty, paid}} as decide() is given it (see _yours)."""
    return {sym: {"qty": float(qty), "paid": paid} for sym, (qty, paid) in _yours(session, run, h).items()}


def your_qty(session: Session, run: StockSubscription, h: stocks.Holdings) -> dict[str, Decimal]:
    """Your own free shares of each symbol the rule watches, now: what a Take profit or Trailing stop sale is sized on
    when it is sent. Hold the account's lock."""
    return {sym: qty for sym, (qty, _) in _yours(session, run, h).items()}


def _yours(session: Session, run: StockSubscription, h: stocks.Holdings) -> dict[str, tuple[Decimal, float | None]]:
    """Your own free shares of each symbol a Take profit or Trailing stop rule watches, and what you paid a share:
    {SYM: {qty, paid}}. Hold the account's lock when this sizes a sale.

    - Free shares: what the account holds, less every book's shares (stock mixes and rules that buy) and every sell
      of yours not final yet (on the shared Demo account, every customer's).
    - On your own paper account, yours are the free shares.
    - On Osprey's shared Demo account, yours are your own orders' net shares (hand orders, orders of stopped mixes and
      rules, and Take profit and Trailing stop sales), less your own sells not final yet, never more than the free
      shares: never another customer's, a mix's or a rule's.
    - paid: first in, first out over those orders of yours (stock_rules.holding_cost). On your own account, only
      orders sent since you connected it count, and paid is never below Alpaca's average price for the account's
      whole holding (which Alpaca keeps through splits): orders from another paper account, from before a paper
      reset, or shares sold and bought again outside Osprey can only make a Take profit sale wait, never send one
      early. None when unknown, and on Osprey's Demo account once the rule has seen a split there (your orders'
      share counts and prices don't follow it, so Take profit waits; on your own account Alpaca's average does)."""
    key = stockmix.account_of(run)
    held = {p.symbol: p for p in h.positions}
    in_books = stockmix.in_mixes(session, key)
    where = [StockOrder.user_key == run.user_key, StockOrder.owner == run.owner,
             StockOrder.symbol.in_(list(run.settings["symbols"])), StockOrder.id.not_in(_booked())]
    if run.owner == "own":  # the paper account connected now: only orders since it was connected
        c = session.get(BrokerConnection, run.user_key)
        if c is not None:
            where.append(StockOrder.at >= c.connected_at)
    mine = list(session.scalars(select(StockOrder).where(*where).order_by(StockOrder.at, StockOrder.id)))
    out: dict[str, tuple[Decimal, float | None]] = {}
    for sym in run.settings["symbols"]:
        pos = held.get(sym)
        if pos is None or pos.qty <= 0:
            out[sym] = (Decimal(0), None)
            continue
        free = pos.qty - in_books.get(sym, Decimal(0)) - stockmix.waiting_hand_sells(session, key, sym, pos.price)
        orders = [o for o in mine if o.symbol == sym]
        paid = sr.holding_cost([{"id": o.id, "symbol": o.symbol, "side": o.side, "qty": float(o.filled_qty or 0),
                                 "price": float(o.filled_price or 0), "day": _day(o.at)}
                                for o in orders if (o.filled_qty or 0) > 0 and (o.filled_price or 0) > 0], sym)
        net = sum(((o.filled_qty or Decimal(0)) * (1 if o.side == "buy" else -1) for o in orders), Decimal(0))
        if run.owner == "osprey":
            waiting = Decimal(0)
            for o in orders:
                if o.side == "sell" and o.status not in NOT_OPEN:
                    asked = o.qty if o.qty is not None else (
                        Decimal(o.usd_cents) / 100 / pos.price if pos.price > 0 else Decimal(0))
                    waiting += max(asked - (o.filled_qty or Decimal(0)), Decimal(0))
            qty = min(net - waiting, free)
            if ((run.state or {}).get(sym) or {}).get("splits"):
                paid = None  # your orders' share counts and prices are from before a split the rule saw
        else:
            qty = free
            if pos.avg_price > 0:  # a wrong first-in-first-out cost may only delay a sale
                paid = max(paid or 0.0, float(pos.avg_price))
        qty = max(qty, Decimal(0)).quantize(BILLIONTH, ROUND_DOWN)
        out[sym] = (qty, paid if qty > 0 else None)
    return out


def facts(session: Session, run: StockSubscription, h: stocks.Holdings | None) -> dict[str, Any]:
    """What stock_rules.decide() is given as `facts`. A rule that buys: {cash (its book's, to the cent, rounded down),
    shares (its book's), fills}. Take profit and Trailing stop: {fills, yours} (`h`, the paper account's holdings, is
    needed for them)."""
    own = fills(session, run)
    if run.mix not in SELLS_YOURS:
        b = stockmix.book(session, run)
        cash = max(b.cash, Decimal(0)).quantize(Decimal("0.01"), ROUND_DOWN)
        return {"cash": float(cash), "shares": {s: float(q) for s, q in sorted(b.shares.items()) if q > 0},
                "fills": own}
    if h is None:
        raise ValueError("a sell-only rule's facts need the paper account's holdings")
    return {"fills": own, "yours": yours(session, run, h)}


# --- the engine's work list, and its decisions ---

def rev(run: StockSubscription, f: Mapping[str, Any], as_of: str) -> str:
    """Names what a rule's decision is made from: its settings, state, its book's cash (in cents) and shares, its
    fills (id and shares), whether you hold each symbol it watches and what you paid (in cents), and the session. A
    decision for anything else is dropped, and the engine decides again from the new list. Another Demo customer's
    trades don't change it."""
    mine = {sym: [float(y["qty"]) > 0, to_cents(Decimal(str(y["paid"]))) if y.get("paid") is not None else None]
            for sym, y in (f.get("yours") or {}).items()}
    raw = json.dumps([rule_of(run), run.state or {}, to_cents(Decimal(str(f.get("cash") or 0))),
                      f.get("shares") or {}, [[x["id"], x["qty"]] for x in f["fills"]], mine, as_of], sort_keys=True)
    return hashlib.sha256(raw.encode()).hexdigest()[:16]


def job(session: Session, run: StockSubscription, as_of: str, h: stocks.Holdings | None) -> dict[str, Any]:
    """A rule on engine-stocks' work list: {kind: "rule", id, rev, asOf, rule, state, facts}. `h`: the paper
    account's holdings, needed for Take profit and Trailing stop."""
    f = facts(session, run, h)
    return {"kind": "rule", "id": run.id, "rev": rev(run, f, as_of), "asOf": as_of, "rule": rule_of(run),
            "state": run.state or {}, "facts": f}


def _shares(pct: Decimal, have: Decimal) -> Decimal:
    """pct% of `have`, in whole billionths down (all of it at 100)."""
    return have if pct >= 100 else (have * pct / 100).quantize(BILLIONTH, ROUND_DOWN)


def _checked(spec: sr.Template, a: Mapping[str, Any], watched: set[str], seen: set[str], lots: Mapping[str, sr.Lot],
             mine: Mapping[str, Decimal]) -> tuple[str | None, Decimal | None]:
    """Whether an action fits the rule: (the problem, or None; the shares a sell sells now)."""
    sym, side = a.get("symbol"), a.get("side")
    if sym not in watched:
        return "not a symbol it watches", None
    if sym in seen:
        return "a second action for the symbol", None
    if spec.buys and side == "buy":
        if (a.get("usd") is None or float(a["usd"]) < 1 or not a.get("ref") or a.get("qty") is not None
                or a.get("lots") or a.get("pct") is not None):
            return "not a buy in dollars", None
        return None, None
    if spec.buys and side == "sell":
        ids = list(dict.fromkeys(str(i) for i in a.get("lots") or ()))
        if a.get("qty") is None or not ids or a.get("pct") is not None or a.get("usd") is not None:
            return "not a sell of its lots", None
        named = [lots.get(i) for i in ids]
        if any(lot is None or lot.symbol != sym for lot in named):
            return "lots that aren't open", None
        open_qty = sum((Decimal(str(lot.qty)) for lot in named if lot is not None), Decimal(0))
        qty = min(Decimal(str(a["qty"])), open_qty).quantize(BILLIONTH, ROUND_DOWN)
        return (None, qty) if qty > 0 else ("no shares to sell", None)
    if not spec.buys and side == "sell":
        if (a.get("pct") is None or not 1 <= float(a["pct"]) <= 100 or a.get("qty") is not None or a.get("lots")
                or a.get("usd") is not None):
            return "not a sell of a percent of your shares", None
        return None, _shares(Decimal(str(a["pct"])), mine.get(str(sym), Decimal(0)))
    return "a buy by a rule that only sells", None


def decided(session: Session, run: StockSubscription, actions: Sequence[Mapping[str, Any]], w: Window,
            now: datetime) -> StockRebalance | None:
    """Turns a rule's actions into one trade (a StockRebalance, `targets` {}): sells first, then buys. Each leg keeps
    its action's label and why, and a sell its lots (a rule that buys) or percent (Take profit, Trailing stop), a buy
    its ref. An action that doesn't fit the rule (a symbol it doesn't watch, a second one for a symbol, the wrong
    kind, lots that aren't open) is left out, with a log. The amounts are estimates at today's prices: each leg is
    sized again when it is sent (stockmix._send_phase), under the account's lock. On Auto-trade it is placed at once
    (when Auto-trade may), otherwise it waits for your OK. None when nothing is left to trade. Raises NotPlanned when
    a price or the paper account can't be read. Does not commit; hold the account's lock."""
    spec = template_of(run)
    lots: dict[str, sr.Lot] = {}
    mine: dict[str, Decimal] = {}
    if spec.buys:
        b = stockmix.book(session, run)
        lots = {lot.id: lot for lot in sr.open_lots(fills(session, run), {s: float(q) for s, q in b.shares.items()})}
    else:
        try:
            h = get_stocks().holdings(stockmix.account_of(run), stocks.broker_at(session, run.owner, run.user_key),
                                      now)
        except ApiError as e:  # its own account needs a new sign-in (never another account)
            raise NotPlanned(e.message) from None
        except BrokerError:
            raise NotPlanned() from None
        mine = your_qty(session, run, h)
    watched = set(run.settings["symbols"])
    seen: set[str] = set()
    kept: list[tuple[Mapping[str, Any], Decimal | None]] = []
    for a in actions:
        problem, qty = _checked(spec, a, watched, seen, lots, mine)
        if problem is not None:
            log.warning("stock rule %s: an action was left out (%s): %s", run.id, problem, a)
            continue
        seen.add(str(a["symbol"]))
        kept.append((a, qty))
    quotes = stockmix._quotes(sorted(seen), now)
    if any(sym not in quotes for sym in seen):
        raise NotPlanned()
    legs: list[dict[str, Any]] = []
    for a, qty in sorted(kept, key=lambda k: k[0]["side"] != "sell"):  # sells first
        sym, side = str(a["symbol"]), str(a["side"])
        leg: dict[str, Any] = {"symbol": sym, "side": side, "usdCents": 0, "qty": None, "orderId": new_id(),
                               "phase": side, "all": False, "status": None, "reason": None,
                               "label": str(a["label"]), "why": str(a["why"])}
        if qty is None:  # a buy, in dollars
            leg["usdCents"], leg["ref"] = to_cents(Decimal(str(a["usd"]))), [str(a["ref"][0]), float(a["ref"][1])]
        else:
            leg["qty"], leg["usdCents"] = stockmix._qty_text(qty), to_cents(qty * quotes[sym].price)
            if spec.buys:
                leg["lots"] = list(dict.fromkeys(str(i) for i in a["lots"]))
            else:
                leg["pct"] = float(a["pct"])
        if leg["usdCents"] < MIN_ORDER_CENTS:
            log.info("stock rule %s: %s %s is under $1 now, left out", run.id, side, sym)
            continue
        legs.append(leg)
    if not legs:
        return None
    return stockmix.open_rebalance(session, run, legs, stockmix.rule_why(stockmix.run_name(run), legs), {}, w, now)


# --- JSON ---

def _f(d: Decimal) -> float:
    return float(d.quantize(Decimal("0.01")))


def _your_shares(session: Session, run: StockSubscription, now: datetime) -> list[dict[str, Any]]:
    """Your shares a sell-only rule watches, for its page; none when the paper account can't be read (a new sign-in
    needed). Raises BrokerError when Alpaca can't be reached (the route answers 503, as for the mixes)."""
    try:
        broker = stocks.broker_at(session, run.owner, run.user_key)
    except ApiError:
        return []
    h = get_stocks().holdings(stockmix.account_of(run), broker, now)
    return [{"symbol": s, "qty": y["qty"]} for s, y in yours(session, run, h).items()]


def rule_json(session: Session, run: StockSubscription, now: datetime, w: Window | None = None) -> dict[str, Any]:
    """The API's StockRule. A rule that buys shows its book (value, cash, shares) and its open buys with the closes
    that sell them; Take profit and Trailing stop show your shares they watch. A stopped rule shows neither: its
    shares and cash became yours."""
    from . import topups

    spec = template_of(run)
    s = run.settings
    live = run.status != "stopped"
    holdings: list[dict[str, Any]] = []
    lots: list[dict[str, Any]] = []
    value: Decimal | None = None
    cash = Decimal(0)
    if spec.buys and live:
        b = stockmix.book(session, run)
        cash = max(b.cash, Decimal(0))
        symbols = list(dict.fromkeys([*s["symbols"], *(sym for sym, q in b.shares.items() if q > 0)]))
        prices = {sym: q.price for sym, q in stockmix._quotes(symbols, now).items()}
        value = b.value(prices)
        for sym in symbols:
            q = max(b.shares.get(sym, Decimal(0)), Decimal(0))
            v = q * prices[sym] if sym in prices else None
            holdings.append({"symbol": sym, "qty": float(q), "valueUsd": _f(v) if v is not None else None})
        shares = {sym: float(q) for sym, q in b.shares.items()}
        lots = sr.lot_views(s, sr.open_lots(fills(session, run), shares), run.state or {})
    last = session.scalars(select(StockRebalance).where(StockRebalance.subscription_id == run.id,
                                                        StockRebalance.status == "done")
                           .order_by(StockRebalance.created_at.desc())).first()
    waiting = session.scalars(select(StockRebalance.id).where(StockRebalance.subscription_id == run.id,
                                                              StockRebalance.status == "waiting")).first()
    return {"id": run.id, "template": spec.key, "name": stockmix.run_name(run), "symbols": list(s["symbols"]),
            "params": dict(s["params"]), "mode": run.mode, "status": run.status, "pausedReason": run.paused_reason,
            "owner": run.owner, "ownerName": OWNER_NAME[run.owner], "allocationUsd": usd(run.allocation_cents),
            "valueUsd": _f(value) if value is not None else None, "cashUsd": _f(cash), "holdings": holdings,
            "lots": lots, "yourShares": _your_shares(session, run, now) if not spec.buys and live else [],
            "createdAt": iso(run.created_at), "lastTradeAt": iso(last.created_at) if last else None,
            "waitingRebalanceId": waiting, "autoTopUp": topups.to_json(session, run.id) if live else None,
            "nextCheckAt": iso(stockmix.next_check(run, w if w is not None else stockmix.window(now), now))}
