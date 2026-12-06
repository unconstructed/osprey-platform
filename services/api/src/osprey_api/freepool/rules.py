"""Simple rules (spec section 8): two templates, a stop-loss required on both. Checked every minute.

A rule watches one or more coins (`coins`), each on its own with the same settings, as if each had its own rule:
its own dip, buys, cap, count and lots.

- buy_the_dip: when a coin falls dropPct from its high over lookbackDays, buy buyPctOfCash% of the free cash there
  was when its dip began; buy again at each further furtherDropPct fall (dropPct, dropPct + furtherDropPct, ...);
  stop when maxPctOfCash% of that cash is used. The dip resets when the price goes above the high it was measured
  from.
- price_drop: buy `usd` of a coin when it falls dropPct within windowHours (measured from after its last buy);
  at most maxRunsPer30d times in any 30 days.
- Each buy fill opens a lot. A lot is sold when the price is stopLossPct below its buy price (or takeProfitPct
  above, if set), capped by what the free pool still holds.

One trade per coin per check, and none for a coin while one of its trades waits for the user's OK. A trade that
isn't made (blocked, skipped, expired) is tried again the next UTC day at the earliest (its decision key holds the
date). All ranges are placeholders.

Rules made before coin lists (2026-12-06) stored one `coin` and one `dip`; they are read as a list of one.
"""

import logging
import math
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import accounts, ledger, risklevels, scheduler
from ..errors import bad_request, not_found
from ..models import Account, Approval, Fill, Rule, RuleLot, User, iso
from ..money import MAX_AMOUNT_USD, MIN_ORDER_CENTS, qty, to_cents, value_cents_of
from ..prices import get_prices
from ..trading.intent import Side, TradeIntent
from ..trading.router import fmt_price, submit
from . import MODES, cancel_pending, dollars

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class Param:
    what: str  # used in messages: "Pick {what} from 1% to 50%."
    label: str
    lo: float
    hi: float
    unit: str  # "%", "days", "hours", "usd", ""
    default: float | None
    whole: bool = False
    optional: bool = False


# Every exit is at least 2% from the buy price: below that, the fees on the buy and the sell (about 0.6%) take most
# of the move (owner, 2026-12-06). The coming trailing stop follows the same rule.
STOP_LOSS = Param("a stop-loss (how far below the buy price to sell)", "Stop-loss", 2, 50, "%", 10)
TAKE_PROFIT = Param("a take-profit (how far above the buy price to sell)", "Take-profit (optional)", 2, 100, "%",
                    None, optional=True)
TEMPLATES: dict[str, dict[str, Any]] = {
    "buy_the_dip": {"name": "Buy the dip", "summary": "Buys when a coin falls from its recent high, and again at "
                                                      "each further fall, up to a cap.", "params": {
        "dropPct": Param("how far it must fall from its high", "Fall from the high", 1, 50, "%", 5),
        "lookbackDays": Param("how many days back to look for the high", "Look back", 1, 7, "days", 7, whole=True),
        "buyPctOfCash": Param("how much of your free cash each buy uses", "Each buy", 1, 100, "%", 10),
        "furtherDropPct": Param("the further fall between buys", "Buy again every further", 1, 50, "%", 5),
        "maxPctOfCash": Param("the most of your free cash this rule may use", "Use at most", 1, 100, "%", 30),
        "stopLossPct": STOP_LOSS, "takeProfitPct": TAKE_PROFIT}},
    "price_drop": {"name": "Price drop", "summary": "Buys a set amount when a coin falls fast, a limited number of "
                                                    "times a month.", "params": {
        "usd": Param("the amount to buy", "Amount", 1, MAX_AMOUNT_USD, "usd", 100),
        "dropPct": Param("how far it must fall", "Fall", 1, 50, "%", 5),
        "windowHours": Param("the time window", "Within", 1, 168, "hours", 24, whole=True),
        "maxRunsPer30d": Param("how many times it may buy in 30 days", "At most, per 30 days", 1, 30, "", 4,
                               whole=True),
        "stopLossPct": STOP_LOSS, "takeProfitPct": TAKE_PROFIT}},
}


def _fmt(n: float, unit: str) -> str:
    if unit == "usd":
        return f"${n:,.0f}" if float(n).is_integer() else f"${n:,.2f}"
    return f"{n:g}%" if unit == "%" else f"{n:g} {unit}".strip()


def templates_json() -> list[dict[str, Any]]:
    """The rule builder's templates (GET /rules/templates). Every range is a placeholder. The app shows a few quick
    picks and takes any typed value in min..max (`whole`: no decimals)."""
    return [{"template": key, "name": t["name"], "summary": t["summary"], "placeholder": True,
             "note": "The values shown are our starting points; change any of them.",
             "params": [{"key": k, "label": p.label, "min": p.lo, "max": p.hi, "unit": p.unit, "default": p.default,
                         "whole": p.whole, "optional": p.optional} for k, p in t["params"].items()]}
            for key, t in TEMPLATES.items()]


def validate(user: User, template: str, params: dict[str, Any], coins: Any) -> dict[str, Any]:
    """The rule's params (its coins under "coins", in the order we list coins), checked; raises a 400 with a
    message for the customer."""
    if template not in TEMPLATES:
        raise bad_request("unknown_template", "Pick a rule: Buy the dip or Price drop.")
    spec: dict[str, Param] = TEMPLATES[template]["params"]
    for k in params:
        if k not in spec:
            raise bad_request("unknown_setting", f"This rule doesn't have a setting called {k}.")
    if not isinstance(coins, list) or not coins:
        raise bad_request("unknown_coin", "Pick at least one coin for this rule.")
    if any(c not in risklevels.TRADE_COINS for c in coins):
        raise bad_request("unknown_coin", "Pick only coins we trade for this rule.")
    out: dict[str, Any] = {"coins": [c for c in risklevels.TRADE_COINS if c in coins]}
    for k, p in spec.items():
        v = params.get(k)
        if v is None:
            if p.optional:
                continue
            if p is STOP_LOSS:
                span = f"{_fmt(p.lo, p.unit)} to {_fmt(p.hi, p.unit)}"
                raise bad_request("stop_loss_required", "Every rule needs a stop-loss: pick how far below the buy "
                                                        f"price to sell ({span}).")
            raise bad_request("missing_setting", f"Please pick {p.what}.")
        if isinstance(v, bool) or not isinstance(v, int | float):
            raise bad_request("bad_setting", f"Please pick {p.what} as a number.")
        if p.whole and v != int(v):
            raise bad_request("bad_setting", f"Please pick {p.what} as a whole number.")
        if not p.lo <= v <= p.hi:
            raise bad_request("bad_setting", f"Pick {p.what} from {_fmt(p.lo, p.unit)} to {_fmt(p.hi, p.unit)}.")
        out[k] = int(v) if v == int(v) else float(v)
    if template == "buy_the_dip" and out["maxPctOfCash"] < out["buyPctOfCash"]:
        raise bad_request("bad_setting", "The most this rule may use must be at least the size of one buy.")
    return out


def listing(items: list[str], last: str) -> str:
    """"BTC", "BTC or ETH", "BTC, ETH or SOL" (`last` is "or" or "and")."""
    return items[0] if len(items) == 1 else f"{', '.join(items[:-1])} {last} {items[-1]}"


def default_name(template: str, params: dict[str, Any]) -> str:
    coins = params["coins"]
    if template == "buy_the_dip":
        return f"Buy the {listing(coins, 'and')} dip" if len(coins) <= 3 else f"Buy the dip in {len(coins)} coins"
    what = listing(coins, "and") if len(coins) <= 3 else f"any of {len(coins)} coins"
    return f"Buy {what} after a {params['dropPct']:g}% drop"


def normal(params: dict[str, Any]) -> dict[str, Any]:
    """The params as stored now: a rule from before coin lists has one `coin`, read as `coins`, a list of one."""
    if "coin" not in params:
        return params
    return {"coins": [params["coin"]]} | {k: v for k, v in params.items() if k != "coin"}


def _dips(rule: Rule) -> dict[str, Any]:
    """Each coin's dip under way. A rule from before coin lists kept its one dip under "dip"."""
    state = rule.state or {}
    if "dips" in state:
        return dict(state["dips"])
    old = state.get("dip")
    return {normal(rule.params)["coins"][0]: old} if old else {}


def _with_dips(state: dict[str, Any] | None, dips: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in (state or {}).items() if k != "dip"} | {"dips": dips}


# --- CRUD ---

def to_json(session: Session, rule: Rule) -> dict[str, Any]:
    lots = session.scalars(select(RuleLot).where(RuleLot.rule_id == rule.id, RuleLot.closed_at.is_(None))
                           .order_by(RuleLot.at))
    p = normal(rule.params)
    return {"id": rule.id, "template": rule.template, "name": rule.name, "coins": p["coins"],
            "params": {k: v for k, v in p.items() if k != "coins"}, "mode": rule.mode,
            "status": rule.status, "createdAt": iso(rule.created_at),
            "lots": [{"coin": lot.coin, "qty": qty(lot.qty_e12), "buyPrice": float(lot.buy_price), "at": iso(lot.at)}
                     for lot in lots], "lastRunAt": iso(rule.last_run_at)}


def list_for(session: Session, user: User, now: datetime) -> list[Rule]:
    acc = accounts.current_account(session, user.key, now)
    return list(session.scalars(select(Rule).where(Rule.account_id == acc.id, Rule.status != "deleted")
                                .order_by(Rule.created_at.desc())))


def get_own(session: Session, user: User, rule_id: str) -> Rule:
    rule = session.get(Rule, rule_id)
    if rule is None or rule.user_key != user.key or rule.status == "deleted":
        raise not_found("We couldn't find that rule.")
    return rule


def _check_mode(mode: str) -> None:
    if mode not in MODES:
        raise bad_request("bad_mode", "Pick Auto-trade or Approve each trade.")


def _name(name: str | None, template: str, params: dict[str, Any]) -> str:
    name = (name or "").strip() or default_name(template, normal(params))
    if len(name) > 60:
        raise bad_request("bad_name", "Please keep the rule's name under 60 characters.")
    return name


def create(session: Session, user: User, now: datetime, *, template: str, name: str | None, coins: Any,
           params: dict[str, Any], mode: str) -> Rule:
    """Saves a new rule and ledgers it. Commits."""
    clean = validate(user, template, params, coins)
    _check_mode(mode)
    acc = accounts.current_account(session, user.key, now)
    rule = Rule(user_key=user.key, account_id=acc.id, template=template, name=_name(name, template, clean),
                params=clean, mode=mode, status="active", created_at=now, state={})
    session.add(rule)
    session.flush()
    _ledger(session, rule, now, "Rule created")
    session.commit()
    return rule


def update(session: Session, user: User, rule: Rule, now: datetime, *, template: str | None = None,
           name: str | None = None, coins: Any = None, params: dict[str, Any] | None = None,
           mode: str | None = None, status: str | None = None) -> Rule:
    """Changes the name, coins, params (merged into the old ones; None turns an optional one off), mode or status.
    New settings restart every dip; a change of coins alone keeps the dips of the coins that stay. A name we made
    follows the coins and settings. Commits. Holds the account lock, so the job's state (lots being sold) isn't
    overwritten."""
    if template is not None and template != rule.template:
        raise bad_request("template_fixed", "A rule's type can't be changed. Please make a new rule instead.")
    if status is not None and status not in ("active", "paused"):
        raise bad_request("bad_status", "A rule can be active or paused.")
    with accounts.account_lock(rule.account_id):
        session.refresh(rule)
        if rule.status == "deleted":
            raise not_found("We couldn't find that rule.")
        if mode is not None:
            _check_mode(mode)
            rule.mode = mode
        if params is not None or coins is not None:
            old = normal(rule.params)
            settings = {k: v for k, v in old.items() if k != "coins"}
            merged = {k: v for k, v in (settings | (params or {})).items() if v is not None}
            clean = validate(user, rule.template, merged, old["coins"] if coins is None else coins)
            if clean != old:
                same = {k: v for k, v in clean.items() if k != "coins"} == settings
                dips = {c: d for c, d in _dips(rule).items() if c in clean["coins"]} if same else {}
                rule.state = _with_dips(rule.state, dips)
                if name is None and rule.name == default_name(rule.template, old):
                    rule.name = default_name(rule.template, clean)
            rule.params = clean
        if name is not None:
            rule.name = _name(name, rule.template, rule.params)
        if status is not None:
            rule.status = status
        if rule.status == "paused":
            cancel_pending(session, user.key, "rule", rule.id, now, "Cancelled when you paused this rule.")
        _ledger(session, rule, now, "Rule paused" if status == "paused" else "Rule changed")
        session.commit()
    return rule


def raise_to_minimums(session: Session, now: datetime) -> None:
    """At startup. A rule's stop-loss or take-profit under the lowest (2%, owner 2026-12-06) moves up to it, and
    Activity and the inbox say so."""
    for rule in session.scalars(select(Rule).where(Rule.status != "deleted")):
        params, raised = dict(rule.params), []
        for key, p in (("stopLossPct", STOP_LOSS), ("takeProfitPct", TAKE_PROFIT)):
            v = params.get(key)
            if isinstance(v, int | float) and not isinstance(v, bool) and v < p.lo:
                params[key] = int(p.lo)
                raised.append(f"{p.label.removesuffix(' (optional)')} {_fmt(p.lo, p.unit)} (was {_fmt(v, p.unit)})")
        if raised:
            rule.params = params
            _ledger(session, rule, now, "Rule changed")
            ledger.add_inbox(session, user_key=rule.user_key, kind="settings_raised", now=now,
                             title=f"We raised a setting of your rule {rule.name}",
                             body=f"{'; '.join(raised)}. That's the new lowest: below it, the fees on the buy and the "
                                  "sell take most of the move. You can change it in the rule's settings.")
    session.commit()


def delete(session: Session, user: User, rule: Rule, now: datetime) -> None:
    """Stops the rule for good; its coins stay in the free pool (nothing is sold). Commits."""
    with accounts.account_lock(rule.account_id):
        rule.status = "deleted"
        cancel_pending(session, user.key, "rule", rule.id, now, "Cancelled when you deleted this rule.")
        _ledger(session, rule, now, "Rule deleted")
        session.commit()


def _ledger(session: Session, rule: Rule, now: datetime, title: str) -> None:
    p = normal(rule.params)
    coins, several = listing(p["coins"], "or"), len(p["coins"]) > 1
    each = " for each coin" if several else ""
    sl = f"stop-loss {p['stopLossPct']:g}%"
    tp = f", take-profit {p['takeProfitPct']:g}%" if "takeProfitPct" in p else ""
    if rule.template == "buy_the_dip":
        what = (f"Buys {p['buyPctOfCash']:g}% of free cash when {coins} is {p['dropPct']:g}% below its "
                f"{p['lookbackDays']}-day high, again every further {p['furtherDropPct']:g}%, up to "
                f"{p['maxPctOfCash']:g}%{each}")
    else:
        what = (f"Buys {dollars(to_cents(p['usd']))} of {coins} when {'one' if several else 'it'} falls "
                f"{p['dropPct']:g}% within {p['windowHours']} hours, at most {p['maxRunsPer30d']} times in 30 "
                f"days{each}")
    mode = "Auto-trade" if rule.mode == "auto" else "Approve each trade"
    ledger.add_entry(session, user_key=rule.user_key, account_id=rule.account_id, kind="rule_changed", now=now,
                     title=f"{title}: {rule.name}", detail=f"{what}; {sl}{tp}. {mode}.", ref_id=rule.id)


# --- the job ---

@dataclass(frozen=True)
class Action:
    coin: str
    side: Side
    cents: int
    why: str
    key: str
    lot: RuleLot | None = None


def run_rules(session: Session, now: datetime) -> None:
    """Job (every minute): each active rule checks each coin's lots, then its trigger: at most one trade a coin."""
    for rule in session.scalars(select(Rule).where(Rule.status == "active").order_by(Rule.created_at)).all():
        try:
            run_rule(session, rule, now)
        except Exception:
            log.exception("rule %s failed", rule.id)
            session.rollback()


def run_rule(session: Session, rule: Rule, now: datetime) -> None:
    acc = session.get(Account, rule.account_id, populate_existing=True)
    user = session.get(User, rule.user_key, populate_existing=True)
    if acc is None or acc.status != "open" or user is None:
        return
    with accounts.account_lock(acc.id):
        session.refresh(rule)  # the user may have changed it since the job started
        if rule.status != "active":
            return
        _sync(session, rule, now)
        if not user.paused:
            watched = normal(rule.params)["coins"]
            # The rule's coins, then any it no longer watches but still holds a lot of (their stop-loss still sells).
            held = session.scalars(select(RuleLot.coin).where(RuleLot.rule_id == rule.id,
                                                              RuleLot.closed_at.is_(None))).all()
            waiting = _waiting(session, rule)
            for coin in dict.fromkeys([*watched, *held]):
                if coin in waiting:
                    continue
                action = _sell_action(session, rule, now, coin) or (
                    _buy_action(session, rule, acc, now, coin) if coin in watched else None)
                if action is not None:
                    _trade(session, rule, acc, now, action)
                    session.commit()  # a later coin's failure must not undo what this trade wrote (its lot closed)
        session.commit()


def _waiting(session: Session, rule: Rule) -> set[str]:
    """The coins with one of this rule's trades waiting for the user's OK: nothing more for them until then."""
    return set(session.scalars(select(Approval.coin).where(
        Approval.user_key == rule.user_key, Approval.source == "rule", Approval.source_id == rule.id,
        Approval.status == "pending")))


def _trade(session: Session, rule: Rule, acc: Account, now: datetime, action: Action) -> None:
    res = submit(session, TradeIntent(
        account_id=acc.id, pool="free", coin=action.coin, side=action.side, usd_cents=action.cents,
        source="rule", why=action.why, mode=rule.mode,  # type: ignore[arg-type]
        source_id=rule.id, source_name=rule.name, decision_key=action.key), now)
    if action.lot is not None:  # a repeat too: a crash may have lost what the first run wrote here
        if res.status == "filled":
            action.lot.closed_at, rule.last_run_at = now, now
        elif res.status == "pending" and res.approval is not None:
            rule.state = rule.state | {"selling": rule.state.get("selling", {}) | {res.approval.id: action.lot.id}}
    _sync(session, rule, now)  # an Auto buy's lot shows at once, and its coin's dip counts it


def _sync(session: Session, rule: Rule, now: datetime) -> None:
    """Opens a lot for each new buy fill of the rule (Auto or approved) and closes lots whose sell was approved."""
    dips = _dips(rule)
    state = _with_dips(rule.state, dips)
    known = select(RuleLot.fill_id).where(RuleLot.rule_id == rule.id, RuleLot.fill_id.is_not(None))
    for f in session.scalars(select(Fill).where(Fill.rule_id == rule.id, Fill.side == "buy",
                                                Fill.id.not_in(known)).order_by(Fill.at)).all():
        session.add(RuleLot(rule_id=rule.id, coin=f.coin, qty_e12=f.qty_e12, buy_price=f.price, at=f.at,
                            fill_id=f.id))
        rule.last_run_at = max(rule.last_run_at or f.at, f.at)
        if dip := dips.get(f.coin):
            dips[f.coin] = dip | {"usedCents": dip["usedCents"] + f.usd_cents, "steps": dip["steps"] + 1}
    selling = dict(state.get("selling", {}))
    for approval_id, lot_id in list(selling.items()):
        a = session.get(Approval, approval_id)
        if a is not None and a.status == "pending":
            continue
        del selling[approval_id]
        lot = session.get(RuleLot, lot_id)
        if a is not None and a.status == "approved" and lot is not None:
            lot.closed_at, rule.last_run_at = a.decided_at or now, a.decided_at or now
    state["selling"] = selling
    rule.state = state
    session.flush()


def _sell_action(session: Session, rule: Rule, now: datetime, coin: str) -> Action | None:
    """A stop-loss or take-profit sell of the coin's oldest lot that needs one, capped by what the free pool holds."""
    p = rule.params
    held = accounts.holdings(session, accounts.free_pool(session, rule.account_id).id)
    for lot in session.scalars(select(RuleLot).where(RuleLot.rule_id == rule.id, RuleLot.coin == coin,
                                                     RuleLot.closed_at.is_(None)).order_by(RuleLot.at)).all():
        price = get_prices().price(lot.coin, now)
        if price is None:
            continue
        change = (price - lot.buy_price) / lot.buy_price * 100
        if change <= -Decimal(str(p["stopLossPct"])):
            why = (f'Your rule "{rule.name}": stop-loss. {lot.coin} is {-change:.1f}% below the '
                   f"{fmt_price(lot.buy_price)} it was bought at.")
        elif "takeProfitPct" in p and change >= Decimal(str(p["takeProfitPct"])):
            why = (f'Your rule "{rule.name}": take-profit. {lot.coin} is {change:.1f}% above the '
                   f"{fmt_price(lot.buy_price)} it was bought at.")
        else:
            continue
        q = min(lot.qty_e12, held.get(lot.coin, 0))
        cents = int(value_cents_of(q, price))
        if cents < MIN_ORDER_CENTS:  # the free pool no longer holds this lot: nothing to sell
            lot.closed_at = now
            continue
        return Action(lot.coin, "sell", cents, why, f"sell:{lot.id}:{now.date()}", lot)
    return None


def _high(coin: str, since: datetime, price: Decimal) -> Decimal:
    """The highest price since `since`: 5-minute bars that started then or later, and the price now."""
    bars = get_prices().candles(coin, since_t=math.ceil(since.timestamp()))
    return max([Decimal(str(b.high)) for b in bars] + [price])


def _buy_action(session: Session, rule: Rule, acc: Account, now: datetime, coin: str) -> Action | None:
    p = rule.params
    price = get_prices().price(coin, now)
    if price is None:
        return None
    if rule.template == "buy_the_dip":
        return _dip(session, rule, acc, now, coin, price)
    buys = select(Fill).where(Fill.rule_id == rule.id, Fill.side == "buy", Fill.coin == coin)
    runs_30d = session.scalar(select(func.count()).select_from(buys.where(Fill.at > now - timedelta(days=30))
                                                               .subquery())) or 0
    if runs_30d >= p["maxRunsPer30d"]:
        return None
    last_buy = session.scalar(select(func.max(Fill.at)).where(Fill.rule_id == rule.id, Fill.side == "buy",
                                                              Fill.coin == coin))
    since = max(now - timedelta(hours=p["windowHours"]), last_buy) if last_buy else now - timedelta(
        hours=p["windowHours"])
    high = _high(coin, since, price)
    drop = (high - price) / high * 100
    if drop < Decimal(str(p["dropPct"])):
        return None
    runs = session.scalar(select(func.count()).select_from(buys.subquery())) or 0
    why = f'Your rule "{rule.name}": {coin} fell {drop:.1f}% within {p["windowHours"]} hours.'
    return Action(coin, "buy", to_cents(p["usd"]), why, f"drop:{coin}:{runs}:{now.date()}")


def _dip(session: Session, rule: Rule, acc: Account, now: datetime, coin: str, price: Decimal) -> Action | None:
    p, dips = rule.params, _dips(rule)
    dip = dips.get(coin)
    if dip is not None and price > Decimal(dip["high"]):  # a new high: the dip is over
        dip = None
    cash = accounts.free_pool(session, acc.id).cash_cents
    if dip is None:
        high = _high(coin, now - timedelta(days=p["lookbackDays"]), price)
        if (high - price) / high * 100 >= Decimal(str(p["dropPct"])):
            dip = {"id": int(now.timestamp()), "high": str(high), "startCents": cash, "usedCents": 0, "steps": 0}
    dips[coin] = dip
    rule.state = _with_dips(rule.state, {c: d for c, d in dips.items() if d is not None})
    if dip is None:
        return None
    ref = Decimal(dip["high"])
    drop = (ref - price) / ref * 100
    if drop < Decimal(str(p["dropPct"])) + dip["steps"] * Decimal(str(p["furtherDropPct"])):
        return None
    start = Decimal(dip["startCents"])
    room = start * Decimal(str(p["maxPctOfCash"])) / 100 - dip["usedCents"]
    cents = int(min(start * Decimal(str(p["buyPctOfCash"])) / 100, room, Decimal(cash)))
    if cents < MIN_ORDER_CENTS:  # the dip's cap is used up (or no cash left)
        return None
    step = f" (buy {dip['steps'] + 1} of this dip)" if dip["steps"] else ""
    why = (f'Your rule "{rule.name}": {coin} is {drop:.1f}% below its {p["lookbackDays"]}-day high of '
           f"{fmt_price(ref)}{step}.")
    return Action(coin, "buy", cents, why, f"dip:{coin}:{dip['id']}:{dip['steps']}:{now.date()}")


scheduler.register("rules", 60, run_rules)
