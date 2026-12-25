"""Simple rules (spec section 8): five templates. Every rule that buys needs a stop-loss. Checked every minute.

A rule watches one or more coins (`coins`), each on its own with the same settings, as if each had its own rule:
its own dip, buys, cap, count, lots and trailing high.

- buy_the_dip: when a coin falls dropPct from its high over lookbackDays, buy buyPctOfCash% of the free cash there
  was when its dip began; buy again at each further furtherDropPct fall (dropPct, dropPct + furtherDropPct, ...);
  stop when maxPctOfCash% of that cash is used. The dip resets when the price goes above the high it was measured
  from; once a stop-loss has sold, the rule buys no more of the coin until then.
- price_drop: buy `usd` of a coin when it falls dropPct within windowHours (measured from after its last buy);
  at most maxRunsPer30d times in any 30 days.
- buy_at_price (one coin): buy `usd` of it once, when its price is at or below `price`. A new price (or coin) arms
  it again and cancels an ask at the old one.
- take_profit: when the free pool holds a coin and its price is risePct above what the free pool paid for it (its
  own first in, first out cost, as in the tax export; a stopped strategy's coins at what it paid), sell sellPct% of
  it; then again each time the price is risePct above the price this rule last sold at. It starts over when the
  free pool holds none of the coin.
- trailing_stop: sell all the free pool's coin when its price falls trailPct from its highest since the free pool
  began holding it (or since the rule was made, if later).
- Each buy fill opens a lot. A lot is sold when the price is stopLossPct below its buy price (or takeProfitPct
  above, if set), capped by what the free pool still holds. Buy the dip sells all its lots of a coin at once, from
  the average price paid for them (owner, 2026-12-24). Take profit and Trailing stop only sell: no lots.

One trade per coin per check, and none for a coin while one of its trades waits for the user's OK. A trade that
isn't made (blocked, skipped, expired) is tried again the next UTC day at the earliest (its decision key holds the
date). All ranges are placeholders.

On the owner's real book (realcrypto/) a rule trades real coins only. Its trades are swaps on Base: none for a coin
while one is on its way; a lot sold by a swap closes only once the swap is booked; and a swap that ends without
trading (the price moved, 0x, the network) is tried again the next minute, at most 5 times a coin a day (its decision
key ends with ':<n>', n the swaps of that coin that ended so that day), so a stop-loss keeps trying. Coins that came
into the wallet from outside Osprey have no purchase price, so Take profit and Trailing stop leave them alone.

Rules made before coin lists (2026-12-06) stored one `coin` and one `dip`; they are read as a list of one.
"""

import logging
import math
from collections import defaultdict, deque
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import accounts, ledger, prices, scheduler
from ..errors import bad_request, not_found
from ..models import Account, Approval, Fill, Pool, RealSwap, Rule, RuleLot, User, iso
from ..money import MAX_AMOUNT_USD, MIN_ORDER_CENTS, QTY_SCALE, qty, to_cents, value_cents_of
from ..prices import get_prices
from ..realcrypto import book as real_book
from ..realcrypto import coins as real_coins
from ..realcrypto import swaps as real_swaps
from ..taxexport import fifo_take, trade_fills
from ..trading.approvals import selling_lots
from ..trading.catchup import UNKNOWN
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
    unit: str  # "%", "days", "hours", "usd" (an amount), "price" (a coin's price in USD), ""
    default: float | None
    whole: bool = False
    optional: bool = False


# Every exit is at least 2% from the buy price: below that, the fees on the buy and the sell (about 0.6%) take most
# of the move (owner, 2026-12-06). Take profit's rise and the trailing stop's fall follow the same rule.
STOP_LOSS = Param("a stop-loss (how far below the buy price to sell)", "Stop-loss", 2, 50, "%", 10)
TAKE_PROFIT = Param("a take-profit (how far above the buy price to sell)", "Take profit", 2, 100, "%",
                    None, optional=True)
TEMPLATES: dict[str, dict[str, Any]] = {
    "buy_the_dip": {"name": "Buy the dip", "summary": "Buys when a coin falls from its recent high, and again at "
                                                      "each further fall, up to a cap.", "params": {
        "dropPct": Param("how far it must fall from its high", "First fall", 1, 50, "%", 5),
        "lookbackDays": Param("how many days back to look for the high", "Look back", 1, 7, "days", 7, whole=True),
        "buyPctOfCash": Param("how much of your free cash each buy uses", "Each buy", 1, 100, "%", 10),
        "furtherDropPct": Param("the further fall between buys", "Then every", 1, 50, "%", 5),
        "maxPctOfCash": Param("the most of your free cash this rule may use", "Most a coin", 1, 100, "%", 30),
        "stopLossPct": STOP_LOSS, "takeProfitPct": TAKE_PROFIT}},
    "price_drop": {"name": "Price drop", "summary": "Buys a set amount when a coin falls fast, a limited number of "
                                                    "times a month.", "params": {
        "usd": Param("the amount to buy", "Amount", 1, MAX_AMOUNT_USD, "usd", 100),
        "dropPct": Param("how far it must fall", "Fall", 1, 50, "%", 5),
        "windowHours": Param("the time window", "Within", 1, 168, "hours", 24, whole=True),
        "maxRunsPer30d": Param("how many times it may buy in 30 days", "Most a month", 1, 30, "", 4,
                               whole=True),
        "stopLossPct": STOP_LOSS, "takeProfitPct": TAKE_PROFIT}},
    "buy_at_price": {"name": "Buy at a price", "summary": "Buys a set amount of a coin once, when its price drops to "
                                                          "the price you pick.", "one_coin": True, "params": {
        "usd": Param("the amount to buy", "Amount", 1, MAX_AMOUNT_USD, "usd", 100),
        "price": Param("the price to buy at", "Buy at", 0.000001, 10_000_000, "price", None),
        "stopLossPct": STOP_LOSS, "takeProfitPct": TAKE_PROFIT}},
    "take_profit": {"name": "Take profit", "summary": "Sells part of a coin you hold when it's up a set % from what "
                                                      "you paid, and again each time it rises that much more.",
                    "sells": True, "params": {
        "risePct": Param("how far above what you paid to sell", "Each rise", 2, 500, "%", 20),
        "sellPct": Param("how much of the coin to sell each time", "Each sale", 1, 100, "%", 25)}},
    "trailing_stop": {"name": "Trailing stop", "summary": "Sells all of a coin you hold when it falls a set % from "
                                                          "its highest price since you bought it.", "sells": True,
                      "params": {
        "trailPct": Param("how far below its highest price to sell", "Fall", 2, 50, "%", 10)}},
}


def _fmt(n: float, unit: str) -> str:
    if unit == "usd":
        return f"${n:,.0f}" if float(n).is_integer() else f"${n:,.2f}"
    if unit == "price":
        return price_text(n)
    return f"{n:g}%" if unit == "%" else f"{n:g} {unit}".strip()


def price_text(p: float) -> str:
    """A price the customer typed, as typed, with commas: "$60,000", "$0.12345" (the app writes it the same way)."""
    whole, _, frac = format(Decimal(str(p)), "f").partition(".")
    return f"${int(whole):,}" + (f".{frac}" if frac else "")


def templates_json() -> list[dict[str, Any]]:
    """The rule builder's templates (GET /rules/templates). Every range is a placeholder. The app shows a few quick
    picks and takes any typed value in min..max (`whole`: no decimals). `buys`: it buys with free cash (and so needs
    a stop-loss and, for Auto-trade, the permission); `oneCoin`: it watches exactly one coin."""
    return [{"template": key, "name": t["name"], "summary": t["summary"], "placeholder": True,
             "buys": not t.get("sells", False), "oneCoin": t.get("one_coin", False),
             "note": "The values shown are our starting points; change any of them.",
             "params": [{"key": k, "label": p.label, "min": p.lo, "max": p.hi, "unit": p.unit, "default": p.default,
                         "whole": p.whole, "optional": p.optional} for k, p in t["params"].items()]}
            for key, t in TEMPLATES.items()]


def validate(user: User, template: str, params: dict[str, Any], coins: Any, kept: Sequence[str] = ()) -> dict[str, Any]:
    """The rule's params (its coins under "coins", in the order we list coins, then any `kept` coin no longer listed),
    checked; raises a 400 with a message for the customer. `kept`: the rule's coins already, which may stay after
    Coinbase stops listing them (or real money stops trading them): it does nothing for such a coin while it has no
    price, and can still be changed, paused or deleted."""
    if template not in TEMPLATES:
        raise bad_request("unknown_template", "Pick a rule: Buy the dip, Price drop, Buy at a price, Take profit or "
                                              "Trailing stop.")
    spec: dict[str, Param] = TEMPLATES[template]["params"]
    for k in params:
        if k not in spec:
            raise bad_request("unknown_setting", f"This rule doesn't have a setting called {k}.")
    if not isinstance(coins, list) or not coins:
        raise bad_request("unknown_coin", "Pick at least one coin for this rule.")
    added = [c for c in coins if c not in kept]
    if any(not isinstance(c, str) or not prices.tradable(c) for c in added):
        raise bad_request("unknown_coin", "Pick only coins we trade for this rule.")
    if accounts.is_real(user.key) and any(not real_coins.is_tradable(c) for c in added):
        raise bad_request("coin_not_real", f"Real money trades only {', '.join(real_coins.tradable())} for now. "
                                           "Pick only those for this rule.")
    listed = prices.get_prices().coins
    out: dict[str, Any] = {"coins": [c for c in listed if c in coins]
                           + [c for c in kept if c in coins and c not in listed]}
    if TEMPLATES[template].get("one_coin") and len(out["coins"]) != 1:
        raise bad_request("one_coin", "Pick one coin: this rule buys that coin at the price you pick.")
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
    few = len(coins) <= 3
    if template == "buy_the_dip":
        return f"Buy the {listing(coins, 'and')} dip" if few else f"Buy the dip in {len(coins)} coins"
    if template == "buy_at_price":
        return f"Buy {coins[0]} at {price_text(params['price'])}"
    if template == "take_profit":
        return f"Take profit on {listing(coins, 'and') if few else f'{len(coins)} coins'} at +{params['risePct']:g}%"
    if template == "trailing_stop":
        return f"Trailing stop on {listing(coins, 'and') if few else f'{len(coins)} coins'} at {params['trailPct']:g}%"
    what = listing(coins, "and") if few else f"any of {len(coins)} coins"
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
            if mode != rule.mode:  # a real swap not sent yet was decided in the old mode: the rule decides again
                real_book.cancel_queued_for(session, user.key, source="rule", source_id=rule.id, now=now,
                                            code="source_changed", reason="Cancelled when you changed this rule.")
            rule.mode = mode
        if params is not None or coins is not None:
            old = normal(rule.params)
            settings = {k: v for k, v in old.items() if k != "coins"}
            merged = {k: v for k, v in (settings | (params or {})).items() if v is not None}
            clean = validate(user, rule.template, merged, old["coins"] if coins is None else coins, old["coins"])
            if clean != old:
                same = {k: v for k, v in clean.items() if k != "coins"} == settings
                dips = {c: d for c, d in _dips(rule).items() if c in clean["coins"]} if same else {}
                rule.state = _with_dips(rule.state, dips)
                if (clean["coins"], clean.get("price")) != (old["coins"], old.get("price")):  # buy at a new price
                    rule.state = {k: v for k, v in rule.state.items() if k != "bought"}
                    if rule.template == "buy_at_price":  # an ask at the old price would buy where you no longer want
                        cancel_pending(session, user.key, "rule", rule.id, now,
                                       "Cancelled when you changed this rule's coin or price.")
                        real_book.cancel_queued_for(session, user.key, source="rule", source_id=rule.id, now=now,
                                                    code="source_changed",
                                                    reason="Cancelled when you changed this rule's coin or price.")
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
                raised.append(f"{p.label} {_fmt(p.lo, p.unit)} (was {_fmt(v, p.unit)})")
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
    exit_ = ""
    if "stopLossPct" in p:
        up = f"up {p['takeProfitPct']:g}% or " if "takeProfitPct" in p else ""
        exits = f"when it's {up}down {p['stopLossPct']:g}%"
        if rule.template == "buy_the_dip":
            exit_ = f". Sells {'all of a coin' if several else 'it all'} {exits} from the average price paid"
        else:
            exit_ = f". Sells {'it' if rule.template == 'buy_at_price' else 'each buy'} {exits}"
    if rule.template == "buy_the_dip":
        what = (f"Buys {p['buyPctOfCash']:g}% of free cash when {coins} is {p['dropPct']:g}% below its "
                f"{p['lookbackDays']}-day high, again every further {p['furtherDropPct']:g}%, up to "
                f"{p['maxPctOfCash']:g}%{each}")
    elif rule.template == "buy_at_price":
        what = (f"Buys {dollars(to_cents(p['usd']))} of {coins} once, when its price is {price_text(p['price'])} or "
                "lower")
    elif rule.template == "take_profit":
        what = (f"Sells {p['sellPct']:g}% of the {coins} you hold when {'one' if several else 'it'} is "
                f"{p['risePct']:g}% above what you paid, and again at each further {p['risePct']:g}% rise{each}")
    elif rule.template == "trailing_stop":
        what = (f"Sells all the {coins} you hold when {'one' if several else 'it'} falls {p['trailPct']:g}% from "
                f"its highest price since you bought it{each}")
    else:
        what = (f"Buys {dollars(to_cents(p['usd']))} of {coins} when {'one' if several else 'it'} falls "
                f"{p['dropPct']:g}% within {p['windowHours']} hours, at most {p['maxRunsPer30d']} times in 30 "
                f"days{each}")
    mode = "Auto-trade" if rule.mode == "auto" else "Approve each trade"
    ledger.add_entry(session, user_key=rule.user_key, account_id=rule.account_id, kind="rule_changed", now=now,
                     title=f"{title}: {rule.name}", detail=f"{what}{exit_}. {mode}.", ref_id=rule.id)


# --- the job ---

@dataclass(frozen=True)
class Action:
    coin: str
    side: Side
    cents: int
    why: str
    key: str
    lots: tuple[RuleLot, ...] = ()
    stop: bool = False  # a stop-loss
    sell_all: bool = False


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
            waiting = _waiting(session, rule, now)
            for coin in dict.fromkeys([*watched, *held]):
                if coin in waiting:
                    continue
                action = _sell_action(session, rule, now, coin) or (
                    _trigger(session, rule, acc, now, coin) if coin in watched else None)
                if action is not None:
                    _trade(session, rule, acc, now, action)
                    session.commit()  # a later coin's failure must not undo what this trade wrote (its lot closed)
        session.commit()


def _waiting(session: Session, rule: Rule, now: datetime) -> set[str]:
    """The coins with one of this rule's trades waiting for the user's OK, or (the real book) on its way to Base, or
    ended with its outcome unknown in the last day (it may have run; reconciliation books it if it did): nothing
    more for them until then."""
    unknown = (RealSwap.status == "failed") & (RealSwap.code == UNKNOWN) & (RealSwap.done_at > now - UNKNOWN_FOR)
    return set(session.scalars(select(Approval.coin).where(
        Approval.user_key == rule.user_key, Approval.source == "rule", Approval.source_id == rule.id,
        Approval.status.in_(("pending", "sending"))))) | set(session.scalars(select(RealSwap.coin).where(
            RealSwap.source == "rule", RealSwap.source_id == rule.id,
            RealSwap.status.in_(real_swaps.ACTIVE) | unknown)))


def _trade(session: Session, rule: Rule, acc: Account, now: datetime, action: Action) -> None:
    key = action.key
    if accounts.is_real(rule.user_key):  # a swap that ended without trading is tried again, at most 5 times a day
        n, tries, gaps, last_gap = _real_tries(session, rule, action.coin, now)
        if tries >= REAL_TRIES:
            return
        if gaps >= GAP_FAST and last_gap is not None and now - last_gap < GAP_WAIT:
            return  # a lasting gap to Coinbase's price: one try every 15 minutes
        key = f"{key}:{n}"
    res = submit(session, TradeIntent(
        account_id=acc.id, pool="free", coin=action.coin, side=action.side, usd_cents=action.cents,
        source="rule", why=action.why, mode=rule.mode,  # type: ignore[arg-type]
        source_id=rule.id, source_name=rule.name, decision_key=key, sell_all=action.sell_all), now)
    # A repeat too: a crash may have lost what the first run wrote here.
    sells = {"lots": [lot.id for lot in action.lots], "stop": action.stop} if action.lots else "all"
    if action.lots and res.status == "filled":
        dips = _dips(rule)
        _sold(rule, dips, action.lots, action.stop, now)
        rule.state = _with_dips(rule.state, dips)
    elif res.status == "pending" and res.approval is not None and (action.lots or action.sell_all):
        # Sized again when approved: the lots, or all the free pool holds then (approvals._free_sell_qty).
        rule.state = rule.state | {"selling": rule.state.get("selling", {}) | {res.approval.id: sells}}
    elif res.status == "sending" and res.swap is not None and action.lots:
        # The real book: the lots close once the swap is booked (_sync), and stay open if it ends without it.
        rule.state = rule.state | {"selling": rule.state.get("selling", {}) | {f"swap:{res.swap.id}": sells}}
    _sync(session, rule, now)  # an Auto buy's lot shows at once, and its coin's dip counts it


REAL_TRIES = 5  # a rule's swaps of one coin that may end without trading in a UTC day (the real book)
# Not counted as a try: 0x's price too far from Coinbase's (a fast market: a stop-loss tries again each minute, the
# first GAP_FAST times in a UTC day, then every GAP_WAIT), the rule changed before it was sent, an outcome not known
# yet (it waits instead: _waiting)
NOT_TRIES = ("price_gap", "source_changed", UNKNOWN)
GAP_FAST = 5
GAP_WAIT = timedelta(minutes=15)
UNKNOWN_FOR = timedelta(hours=24)  # reconciliation's LOOK_FOR


def _real_tries(session: Session, rule: Rule, coin: str,
                now: datetime) -> tuple[int, int, int, datetime | None]:
    """How many of the rule's swaps of `coin` ended without trading today (UTC): all of them (each try's own key),
    those that count toward REAL_TRIES, and those that ended price_gap, with when the last of those ended."""
    day = datetime.combine(now.date(), datetime.min.time(), now.tzinfo)
    ended = session.execute(select(RealSwap.code, RealSwap.done_at).where(
        RealSwap.source == "rule", RealSwap.source_id == rule.id, RealSwap.coin == coin,
        RealSwap.status.in_(("failed", "expired", "cancelled")), RealSwap.created_at >= day)).all()
    gaps = [done for code, done in ended if code == "price_gap" and done is not None]
    return (len(ended), sum(1 for code, _ in ended if code not in NOT_TRIES), len(gaps),
            max(gaps) if gaps else None)


def _sold(rule: Rule, dips: dict[str, Any], lots: Sequence[RuleLot], stop: bool, at: datetime) -> None:
    """Closes the lots a sell sold. A stop-loss ends the buying in its coin's dip (`dips` is changed)."""
    for lot in lots:
        lot.closed_at = at
        if stop and (dip := dips.get(lot.coin)):
            dips[lot.coin] = dip | {"stopped": True}
    rule.last_run_at = at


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
        if rule.template == "buy_at_price":
            state["bought"] = True  # once: a new price arms it again
        if dip := dips.get(f.coin):
            dips[f.coin] = dip | {"usedCents": dip["usedCents"] + f.usd_cents, "steps": dip["steps"] + 1}
    selling = dict(state.get("selling", {}))
    for approval_id, sells in list(selling.items()):
        stop = isinstance(sells, dict) and sells["stop"]
        if approval_id.startswith("swap:"):  # the real book: a sell on its way to Base
            swap = session.get(RealSwap, approval_id.removeprefix("swap:"))
            if swap is not None and swap.status in real_swaps.ACTIVE:
                continue
            del selling[approval_id]
            lots = selling_lots(session, sells)
            if swap is not None and swap.status == "confirmed" and lots:
                _sold(rule, dips, lots, stop, swap.done_at or now)
            elif swap is not None and swap.done_e12:  # some legs sold, the oldest lots first: the rest stays open
                sold = swap.done_e12
                for lot in lots:
                    take = min(lot.qty_e12, sold)
                    lot.qty_e12, sold = lot.qty_e12 - take, sold - take
                    if lot.qty_e12 == 0:
                        lot.closed_at = swap.done_at or now
            continue
        a = session.get(Approval, approval_id)
        if a is not None and a.status in ("pending", "sending"):
            continue
        del selling[approval_id]
        if a is not None and a.status == "approved" and (lots := selling_lots(session, sells)):
            _sold(rule, dips, lots, stop, a.decided_at or now)
    state["selling"] = selling
    rule.state = state
    session.flush()


def _sell_action(session: Session, rule: Rule, now: datetime, coin: str) -> Action | None:
    """A stop-loss or take-profit sell, capped by what the free pool holds: all the coin's lots at once from the
    average paid (Buy the dip), else the oldest lot that needs one."""
    p = rule.params
    price = get_prices().price(coin, now)
    if price is None:
        return None
    held = accounts.holdings(session, accounts.free_pool(session, rule.account_id).id).get(coin, 0)
    lots = session.scalars(select(RuleLot).where(RuleLot.rule_id == rule.id, RuleLot.coin == coin,
                                                 RuleLot.closed_at.is_(None)).order_by(RuleLot.at)).all()
    for group in [lots] if rule.template == "buy_the_dip" and lots else [[lot] for lot in lots]:
        q = sum(lot.qty_e12 for lot in group)
        paid = group[0].buy_price
        if len(group) > 1 and q:
            paid = sum((lot.qty_e12 * lot.buy_price for lot in group), Decimal(0)) / q
        change = (price - paid) / paid * 100
        stop = change <= -Decimal(str(p["stopLossPct"]))
        if not stop and not ("takeProfitPct" in p and change >= Decimal(str(p["takeProfitPct"]))):
            continue
        cents = int(value_cents_of(min(q, held), price))
        if cents < MIN_ORDER_CENTS:  # the free pool no longer holds these lots: nothing to sell
            for lot in group:
                lot.closed_at = now
            continue
        what = f"the {fmt_price(paid)} it was bought at" if len(group) == 1 else f"the {fmt_price(paid)} average paid"
        why = (f'Your rule "{rule.name}": {"stop-loss" if stop else "take-profit"}. {coin} is {abs(change):.1f}% '
               f"{'below' if stop else 'above'} {what}.")
        # The newest lot is in the key: a buy since a refused sell moves the average, so it is a new trade.
        return Action(coin, "sell", cents, why, f"sell:{group[-1].id}:{now.date()}", tuple(group), stop)
    return None


def _high(coin: str, since: datetime, price: Decimal) -> Decimal:
    """The highest price since `since`: 5-minute bars that started then or later, and the price now. A coin read for
    the first time has no bars until the next candles job backfills them: the price now alone until then."""
    bars = get_prices().candles(coin, since_t=math.ceil(since.timestamp()))
    return max([Decimal(str(b.high)) for b in bars] + [price])


def _trigger(session: Session, rule: Rule, acc: Account, now: datetime, coin: str) -> Action | None:
    """The rule's own trade for the coin when its trigger is met: a buy, or for Take profit and Trailing stop a
    sell."""
    p = rule.params
    price = get_prices().price(coin, now)
    if price is None:
        return None
    if rule.template == "buy_the_dip":
        return _dip(session, rule, acc, now, coin, price)
    if rule.template == "buy_at_price":
        return _at_price(rule, now, coin, price)
    if rule.template in ("take_profit", "trailing_stop"):
        free = accounts.free_pool(session, acc.id)
        held = accounts.holdings(session, free.id).get(coin, 0)
        paid, since, bought = _holding(session, free, coin)
        if accounts.is_real(rule.user_key):  # coins from outside Osprey have no purchase price: left alone
            held = min(held, bought)
        if value_cents_of(held, price) < MIN_ORDER_CENTS or paid is None or since is None:  # holds none
            if coin in rule.state.get("trails", {}):
                rule.state = rule.state | {"trails": {c: t for c, t in rule.state["trails"].items() if c != coin}}
            return None
        if rule.template == "take_profit":
            return _take_profit(session, rule, now, coin, price, held, paid, since)
        return _trailing(rule, now, coin, price, held, since)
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
    if dip.get("stopped") or drop < Decimal(str(p["dropPct"])) + dip["steps"] * Decimal(str(p["furtherDropPct"])):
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


def _at_price(rule: Rule, now: datetime, coin: str, price: Decimal) -> Action | None:
    p = rule.params
    if rule.state.get("bought") or price > Decimal(str(p["price"])):
        return None
    why = (f'Your rule "{rule.name}": {coin} is at {fmt_price(price)}, at or below the {price_text(p["price"])} you '
           "picked.")
    return Action(coin, "buy", to_cents(p["usd"]), why, f"at:{coin}:{p['price']}:{now.date()}")


def _holding(session: Session, free: Pool, coin: str) -> tuple[Decimal | None, datetime | None, int]:
    """The free pool's coin from its own trades: what it cost per coin, fees included (the buys it still holds, first
    in, first out, as in the tax export; a stopped strategy's coins at what that strategy paid, as if bought when they
    moved here), since when it has held some without a break (a sell that leaves under $1 ends one holding), and how
    much of the coin those buys are (qty_e12). (None, None, 0) when it holds none."""
    closed = sorted((p.closed_at, p.id) for p in session.scalars(
        select(Pool).where(Pool.account_id == free.account_id, Pool.closed_at.is_not(None))) if p.closed_at)
    books: dict[str, deque[list[Decimal]]] = defaultdict(deque)
    since: datetime | None = None

    def moved(until: datetime | None) -> None:  # stopped strategies' coins, into the free pool
        nonlocal since
        while closed and (until is None or closed[0][0] <= until):
            at, pool_id = closed.pop(0)
            lots = books.pop(pool_id, deque())
            if lots and since is None:
                since = at
            books[free.id].extend(lots)

    for f in session.scalars(trade_fills(account_id=free.account_id, coin=coin)):
        moved(f.at)
        book = books[f.pool_id]
        if f.side == "buy":
            book.append([Decimal(f.qty_e12), Decimal(f.usd_cents)])
            if f.pool_id == free.id and since is None:
                since = f.at
        else:
            fifo_take(book, Decimal(f.qty_e12))
            left = int(sum((lot[0] for lot in book), Decimal(0)))
            if f.pool_id == free.id and value_cents_of(left, f.price) < MIN_ORDER_CENTS:
                since = None
    moved(None)
    q = sum((lot[0] for lot in books[free.id]), Decimal(0))
    if q <= 0 or since is None:
        return None, None, 0
    return sum((lot[1] for lot in books[free.id]), Decimal(0)) / 100 / (q / QTY_SCALE), since, int(q)


def _take_profit(session: Session, rule: Rule, now: datetime, coin: str, price: Decimal, held: int, paid: Decimal,
                 since: datetime) -> Action | None:
    """Sells sellPct% of the free pool's coin when the price is risePct above what it paid, or above this rule's last
    sale since the free pool began holding it, whichever is higher."""
    p = rule.params
    last = session.execute(select(Fill.id, Fill.price).where(
        Fill.rule_id == rule.id, Fill.coin == coin, Fill.side == "sell", Fill.at >= since)
        .order_by(Fill.at.desc()).limit(1)).first()
    ref = paid if last is None else max(paid, last.price)
    if price < ref * (1 + Decimal(str(p["risePct"])) / 100):
        return None
    cents = int(value_cents_of(held, price) * Decimal(str(p["sellPct"])) / 100)
    if cents < MIN_ORDER_CENTS:
        return None
    up = (price - paid) / paid * 100
    why = f'Your rule "{rule.name}": take profit. {coin} is {up:.1f}% above the {fmt_price(paid)} you paid'
    why += "." if last is None or last.price <= paid else f", and above the {fmt_price(last.price)} it last sold at."
    # One try a day for each step up: the key changes after a sale, not when what was paid moves.
    step = last.id if last is not None else int(since.timestamp())
    return Action(coin, "sell", cents, why, f"tp:{coin}:{step}:{now.date()}", sell_all=p["sellPct"] >= 100)


def _trailing(rule: Rule, now: datetime, coin: str, price: Decimal, held: int, since: datetime) -> Action | None:
    """Sells all the free pool's coin when the price is trailPct below its highest since the free pool began holding
    it (or since the rule was made, if later). The high is kept in the rule's state for that holding and raised
    every check; a new holding starts a new one."""
    p = rule.params
    start = int(max(rule.created_at, since).timestamp())
    trails = dict(rule.state.get("trails", {}))
    trail = trails.get(coin)
    if trail is None or trail.get("since") != start:
        trail = {"since": start, "high": "0", "at": start}
    # Bars from the one under way at the last check (only the last week of bars is kept), and the price now.
    high = max(Decimal(trail["high"]), _high(coin, datetime.fromtimestamp(trail["at"] - 300, UTC), price))
    trails[coin] = trail | {"high": str(high), "at": int(now.timestamp())}
    rule.state = rule.state | {"trails": trails}
    fall = (high - price) / high * 100
    if fall < Decimal(str(p["trailPct"])):
        return None
    why = (f'Your rule "{rule.name}": trailing stop. {coin} is {fall:.1f}% below {fmt_price(high)}, its highest '
           "since you bought it.")
    # The real book sells what its own buys hold (`held` is cut to it), never coins that came from outside.
    return Action(coin, "sell", int(value_cents_of(held, price)), why, f"trail:{coin}:{start}:{now.date()}",
                  sell_all=not accounts.is_real(rule.user_key))


scheduler.register("rules", 60, run_rules)
