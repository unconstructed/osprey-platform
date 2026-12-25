"""Stock rules: the customer's own rules on stocks and funds, checked once a day on daily closes.

Five templates, as in crypto: Buy the dip, Price drop, Buy at a price (rules that buy, each buy with a stop-loss) and
Take profit, Trailing stop (rules that only sell your own shares). Stand-ins for the alpha, not lab strategies: every
range and default is a placeholder. Pure Python, no I/O. Kept apart from the crypto strategies: never in `ALL`.

Once a session (when the trading window opens, 10:00 New York) engine-stocks calls decide() with the last closed
session's daily closes. The same decide(), open_lots(), holding_cost() and split ratios run live and in Test it first.

**The contract (parts 2-4).** decide(rule, closes, state, facts, as_of) -> RuleDecision

- `rule`: {template, symbols, params, since}. `since` is the New York date (ISO) the rule was made. Settings are fixed
  once a rule starts, so validate() has already accepted them.
- `closes`: {SYM: [(day, close), ...]}, oldest first: up to SESSIONS daily closes ending at `as_of`, adjusted for
  splits and dividends. `day` is an ISO date string or a date. A symbol with no close on `as_of` is skipped.
- `state`: what the last decision returned ({} at the start). It is never changed. Per symbol:
  {seen: [day, close] (the last look), splits: [{day, asOf, ratio, close}], from: day (sell-only: the holding's start),
  dip: {from: day, startCash} (Buy the dip)}. Only keys in use are kept.
- `facts`:
  - cash: the rule's own cash (rules that buy), USD
  - shares: {SYM: qty}, the rule's book (rules that buy)
  - fills: the rule's own filled orders, oldest first. A Fill is
    {id, symbol, side: "buy" | "sell", qty (filled shares, > 0), price (the fill's average), day (the New York date of
    the order), lots?: [buy fill ids a sell named], ref?: [day, close] (the close a buy was decided on)}
  - yours: {SYM: {qty, paid}} (sell-only rules): your own free shares and what you paid a share (holding_cost(), never
    below the broker's average price on your own account). paid may be None.
- `as_of`: the session decided on (ISO date or date).

RuleDecision.actions (at most one per symbol; RuleAction.to_json() is the decision's action):
- a buy: {symbol, side: "buy", usd, ref: [as_of, close]}, all buys together within the rule's cash
- a sell by a rule that buys: {symbol, side: "sell", qty, lots: [ids]} (every lot of the symbol that needs selling)
- a sell by a sell-only rule: {symbol, side: "sell", pct} (of your shares, sized when sent; 100 is all)
Each carries a `label` ("stop-loss", "dip buy", ...) and a `why` ("SPY closed at $529.80, 10.2% below ...").

**Lots** (open_lots: worked out from fills, never stored). Each filled buy opens a lot: its shares, its fill price and
its day. A sell closes the lots it names (all of a symbol's lots if it names none), oldest first; a part fill leaves
the rest open. Lots are then trimmed, newest first, to the book's shares (shares traded outside Osprey). At each look a
lot is sold when the close is stopLossPct or more below its price, or, if set, takeProfitPct or more above it. Buy the
dip sells all its lots of a symbol at once, from the average paid a share (owner, 2026-12-24), and buys no more of it in
a dip that ended in a sale at a loss. An exit wins over the template's own trade of that symbol in that session.

**Splits.** Each look keeps the last close it saw (seen). When the next look's closes put that day's close SPLIT_MOVE
or more away from it, a split is recorded with its ratio (new / old). A lot bought on or before `day` is multiplied by
the ratio; one bought after `day` and up to `asOf` (the previous look's buys) is multiplied when its price is nearer
the old close than the new one. Buy at a price's price is multiplied for a rule made on or before `asOf`. Books'
share counts don't follow splits, and Take profit waits on a symbol once a split is recorded during the holding (what
you paid is in the old prices), until the holding ends and starts again.

**Holding start** (sell-only rules): `from` is the first look that sees $1 or more of your shares at the close; it is
cleared below $1. For Trailing stop it is also reset after a gap in looks (paused, engine down): a new high can only
be more lenient. Take profit keeps it over a gap, so a gap never lowers the price of its last sale it compares with.
"""

from __future__ import annotations

import copy
import math
import re
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any, Literal

from .stock_mix import MIN_LEG_USD

SYMBOL = re.compile(r"[A-Z][A-Z0-9.]{0,9}")
MAX_SYMBOLS = 10  # placeholder
MIN_MONEY_USD = 100  # placeholder: the least money for a rule that buys
MIN_AMOUNT_USD = 2  # the least a Price drop or Buy at a price buys: Alpaca's smallest order is $1 (owner, 2026-12-15)
MAX_USD = 10_000_000  # only catches typos (the API's MAX_AMOUNT_USD)
SESSIONS = 240  # the closes a look gets (engine-stocks' SPY_SESSIONS)
SPLIT_MOVE = 0.2  # placeholder: a seen close that moved this much is a split (dividends never move it that far)
MAX_LOTS = 200  # one sell names at most this many lots
RUNS_DAYS = 30  # Price drop's "at most, per 30 days"
NOTE = "Checked once a day, on closing prices. The values shown are our starting points; change any of them."
EPS = 1e-9  # float noise in "at least" and "at or below"

Side = Literal["buy", "sell"]


@dataclass(frozen=True, slots=True)
class Param:
    key: str
    label: str
    what: str  # in messages: "Pick {what} from 1% to 50%."
    lo: float
    hi: float
    unit: str  # '%', 'days' (trading days), 'usd' (an amount), 'price' (a share's price in USD) or ''
    default: float | None
    whole: bool = False
    optional: bool = False


@dataclass(frozen=True, slots=True)
class Template:
    key: str
    name: str
    summary: str
    buys: bool  # buys with its own money (and needs a stop-loss); otherwise it sells only your own shares
    one_symbol: bool
    params: tuple[Param, ...]


# Every exit is at least 2% from the buy price, as in crypto.
STOP_LOSS = Param("stopLossPct", "Stop-loss", "a stop-loss (how far below the buy price to sell)", 2, 50, "%", 10)
TAKE_PROFIT = Param("takeProfitPct", "Take profit", "a take-profit (how far above the buy price to sell)",
                    2, 100, "%", None, optional=True)
AMOUNT = Param("usd", "Amount", "the amount to buy", MIN_AMOUNT_USD, MAX_USD, "usd", 100)
MONEY = Param("allocationUsd", "Money for this rule", "the money for this rule", MIN_MONEY_USD, MAX_USD, "usd", None)

TEMPLATES: dict[str, Template] = {t.key: t for t in (
    Template("buy_the_dip", "Buy the dip", "Buys when the price closes well below its recent high, and again at each "
             "further fall, up to a cap.", True, False, (
                 Param("dropPct", "First fall", "how far it must fall from its high", 1, 50, "%", 5),
                 Param("lookbackDays", "Look back", "how many trading days back to look for the high", 5, 60, "days",
                       20, whole=True),
                 Param("buyPctOfCash", "Each buy", "how much of its cash each buy uses", 1, 100, "%", 25),
                 Param("furtherDropPct", "Then every", "the further fall between buys", 1, 50, "%", 5),
                 Param("maxPctOfCash", "Most a stock", "the most of its cash one dip may use", 1, 100, "%", 100),
                 STOP_LOSS, TAKE_PROFIT)),
    Template("price_drop", "Price drop", "Buys a set amount when the price falls fast, a limited number of times a "
             "month.", True, False, (
                 AMOUNT,
                 Param("dropPct", "Fall", "how far it must fall", 1, 50, "%", 5),
                 Param("windowDays", "Within", "how many trading days the fall may take", 1, 20, "days", 5,
                       whole=True),
                 Param("maxRunsPer30d", "Most a month", "how many times it may buy in 30 days", 1, 20, "", 4,
                       whole=True),
                 STOP_LOSS, TAKE_PROFIT)),
    Template("buy_at_price", "Buy at a price", "Buys a set amount once, when the price closes at or below the price "
             "you pick.", True, True, (
                 AMOUNT,
                 Param("price", "Buy at", "the price to buy at", 0.01, 1_000_000, "price", None),
                 STOP_LOSS, TAKE_PROFIT)),
    Template("take_profit", "Take profit", "Sells part of your shares when they close a set % above what you paid, "
             "and again each time they rise that much more.", False, False, (
                 Param("risePct", "Each rise", "how far above what you paid to sell", 2, 500, "%", 20),
                 Param("sellPct", "Each sale", "how much of your shares to sell each time", 1, 100, "%", 25))),
    Template("trailing_stop", "Trailing stop", "Sells all your shares when they close a set % below their highest "
             "close since you've held them.", False, False, (
                 Param("trailPct", "Fall", "how far below its highest close to sell", 2, 50, "%",
                       10),)),
)}

LABELS = {"buy_the_dip": "dip buy", "price_drop": "price drop buy", "buy_at_price": "buy at your price",
          "take_profit": "take profit", "trailing_stop": "trailing stop"}
MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


# --- words ---

def price_text(p: float) -> str:
    """A share price: "$590.12", "$1,234.50", "$0.0123" (2 to 4 decimals)."""
    whole, _, frac = f"{p:,.4f}".partition(".")
    frac = frac.rstrip("0").ljust(2, "0")
    return f"${whole}.{frac}"


def usd_text(v: float) -> str:
    """An amount: "$100", "$1,250.50"."""
    return f"${v:,.0f}" if float(v).is_integer() else f"${v:,.2f}"


def _pct(share: float) -> str:
    """A measured move: 0.1023 -> "10.2%"."""
    return f"{share * 100:.1f}%"


def _day_text(day: str) -> str:
    """"2026-12-12" -> "Dec 12"."""
    d = date.fromisoformat(day)
    return f"{MONTHS[d.month - 1]} {d.day}"


def _days(n: float) -> str:
    return f"{n:g} trading day" + ("" if n == 1 else "s")


def _span(p: Param) -> str:
    if p.unit == "%":
        return f"{p.lo:g}% to {p.hi:g}%"
    if p.unit == "days":
        return f"{p.lo:g} to {_days(p.hi)}"
    if p.unit == "usd":
        return f"{usd_text(p.lo)} to {usd_text(p.hi)}"
    if p.unit == "price":
        return f"{price_text(p.lo)} to {price_text(p.hi)}"
    return f"{p.lo:g} to {p.hi:g}"


def listing(items: Sequence[str], last: str) -> str:
    """"SPY", "SPY and QQQ", "SPY, QQQ and DIA" (`last` is "and" or "or")."""
    return items[0] if len(items) == 1 else f"{', '.join(items[:-1])} {last} {items[-1]}"


def _few(symbols: Sequence[str], last: str = "and") -> str:
    return listing(symbols, last) if len(symbols) <= 3 else f"{len(symbols)} stocks"


# --- templates and settings ---

def templates_json() -> list[dict[str, Any]]:
    """The stock rule builder's templates (GET /stocks/rules/templates), in the RuleTemplate shape. Every range is a
    placeholder. `buys`: it buys with its own money and needs a stop-loss; `oneCoin`: it watches exactly one symbol."""
    return [{"template": t.key, "name": t.name, "summary": t.summary, "placeholder": True, "buys": t.buys,
             "oneCoin": t.one_symbol, "note": NOTE,
             "params": [{"key": p.key, "label": p.label, "min": p.lo, "max": p.hi, "unit": p.unit,
                         "default": p.default, "whole": p.whole, "optional": p.optional} for p in t.params]}
            for t in TEMPLATES.values()]


def _decimals(v: float, n: int) -> bool:
    return abs(v - round(v, n)) < EPS * max(1.0, abs(v))


def _number(p: Param, v: Any) -> int | float:
    if isinstance(v, bool) or not isinstance(v, int | float) or not math.isfinite(v):
        raise ValueError(f"Please pick {p.what} as a number.")
    if p.whole and v != int(v):
        raise ValueError(f"Please pick {p.what} as a whole number.")
    if p.unit == "usd" and not _decimals(v, 2):
        raise ValueError(f"Please pick {p.what} in dollars and cents.")
    if p.unit == "price" and not _decimals(v, 4):
        raise ValueError(f"Please pick {p.what} with at most 4 decimals.")
    if not p.lo <= v <= p.hi:
        raise ValueError(f"Pick {p.what} from {_span(p)}.")
    v = round(v, 2 if p.unit == "usd" else 4 if p.unit == "price" else 9)
    return int(v) if v == int(v) else float(v)


def _check(template: Any, symbols: Any, params: Any,
           can_trade: Callable[[str], bool] | None = None) -> tuple[Template, list[str], dict[str, int | float]]:
    """The template, its symbols (upper-cased, in the order given) and its params (defaults filled in; an optional
    one turned off is left out). Raises ValueError with a message for the customer."""
    t = TEMPLATES.get(template) if isinstance(template, str) else None
    if t is None:
        raise ValueError("Pick a rule: Buy the dip, Price drop, Buy at a price, Take profit or Trailing stop.")
    if not isinstance(symbols, list | tuple) or not symbols:
        raise ValueError("Pick at least one stock or fund for this rule.")
    if len(symbols) > MAX_SYMBOLS:
        raise ValueError(f"A rule watches at most {MAX_SYMBOLS} stocks or funds.")
    out: list[str] = []
    for raw in symbols:
        symbol = raw.strip().upper() if isinstance(raw, str) else ""
        if not symbol:
            raise ValueError("Pick a stock or fund for this rule.")
        if not SYMBOL.fullmatch(symbol) or (can_trade is not None and not can_trade(symbol)):
            raise ValueError(f"{symbol} can't be traded here.")
        if symbol in out:
            raise ValueError(f"{symbol} is in this rule twice.")
        out.append(symbol)
    if t.one_symbol and len(out) != 1:
        raise ValueError("Pick one stock or fund: this rule buys it at the price you pick.")
    params = params if params is not None else {}
    if not isinstance(params, Mapping):
        raise ValueError("Please pick this rule's settings.")
    by_key = {p.key: p for p in t.params}
    for k in params:
        if k not in by_key:
            raise ValueError(f'This rule has no setting called "{k}".')
    values: dict[str, int | float] = {}
    for p in t.params:
        v = params.get(p.key)
        if v is None:
            if p.optional:
                continue
            if p is STOP_LOSS:
                raise ValueError(f"Every rule needs a stop-loss: pick how far below the buy price to sell "
                                 f"({_span(p)}).")
            if p.default is None:
                raise ValueError(f"Please pick {p.what}.")
            v = p.default
        values[p.key] = _number(p, v)
    if t.key == "buy_the_dip" and values["maxPctOfCash"] < values["buyPctOfCash"]:
        raise ValueError("The most this rule may use must be at least the size of one buy.")
    return t, out, values


SETTING_KEYS = ("template", "symbols", "params", "allocationUsd")


def validate(settings: Mapping[str, Any] | None, can_trade: Callable[[str], bool] | None = None) -> dict[str, Any]:
    """A rule's settings (StockRuleSettings), checked: {template, symbols, params, allocationUsd}, with defaults
    filled in. `can_trade`, when given, says whether the broker offers a symbol. Raises ValueError with a message for
    the customer: an unknown template or setting; not 1 to MAX_SYMBOLS good symbols (one for Buy at a price); no
    stop-loss on a rule that buys; a value out of range or not whole; under MIN_MONEY_USD for a rule that buys, or
    any money for one that only sells; an amount over the money; Most a stock under Each buy."""
    settings = settings or {}
    for k in settings:
        if k not in SETTING_KEYS:
            raise ValueError(f'A stock rule has no setting called "{k}".')
    t, symbols, params = _check(settings.get("template"), settings.get("symbols"), settings.get("params"), can_trade)
    money = settings.get("allocationUsd")
    if not t.buys:
        if money not in (None, 0):
            raise ValueError("This rule sells only your own shares, so it needs no money.")
        return {"template": t.key, "symbols": symbols, "params": params, "allocationUsd": 0}
    if money is None:
        raise ValueError("Please pick the money for this rule.")
    if isinstance(money, int | float) and not isinstance(money, bool) and money < MIN_MONEY_USD:
        raise ValueError(f"Money for this rule starts at {usd_text(MIN_MONEY_USD)}.")
    allocation = _number(MONEY, money)
    if params.get("usd", 0) > allocation:
        raise ValueError(f"The amount to buy can't be more than the money for this rule ({usd_text(allocation)}).")
    return {"template": t.key, "symbols": symbols, "params": params, "allocationUsd": allocation}


def default_name(rule: Mapping[str, Any]) -> str:
    """The name a rule gets when the customer gives none: "Buy the SPY dip", "Trailing stop on AAPL at 10%"."""
    t, symbols, p = _check(rule.get("template"), rule.get("symbols"), rule.get("params"))
    few = len(symbols) <= 3
    if t.key == "buy_the_dip":
        return f"Buy the {listing(symbols, 'and')} dip" if few else f"Buy the dip in {len(symbols)} stocks"
    if t.key == "buy_at_price":
        return f"Buy {symbols[0]} at {price_text(p['price'])}"
    if t.key == "take_profit":
        return f"Take profit on {_few(symbols)} at +{p['risePct']:g}%"
    if t.key == "trailing_stop":
        return f"Trailing stop on {_few(symbols)} at {p['trailPct']:g}%"
    what = listing(symbols, "and") if few else f"any of {len(symbols)} stocks"
    return f"Buy {what} after a {p['dropPct']:g}% drop"


def summary_text(rule: Mapping[str, Any]) -> str:
    """What a rule does, in plain words (the "What it does" line)."""
    t, symbols, p = _check(rule.get("template"), rule.get("symbols"), rule.get("params"))
    each = " for each stock" if len(symbols) > 1 else ""
    one = "one closes" if len(symbols) > 1 else "it closes"
    up = f"up {p['takeProfitPct']:g}% or " if "takeProfitPct" in p else ""
    exits = f"when it closes {up}down {p.get('stopLossPct', 0):g}%."
    if t.key == "buy_the_dip":
        return (f"Buys with {p['buyPctOfCash']:g}% of its cash when {_few(symbols, 'or')} closes {p['dropPct']:g}% "
                f"below its {p['lookbackDays']:g}-day high, again every further {p['furtherDropPct']:g}%, up to "
                f"{p['maxPctOfCash']:g}%{each}. Sells {'all of a stock' if len(symbols) > 1 else 'it all'} "
                f"{exits[:-1]} from the average price paid.")
    if t.key == "price_drop":
        return (f"Buys {usd_text(p['usd'])} of {_few(symbols, 'or')} when {one} {p['dropPct']:g}% below its "
                f"{p['windowDays']:g}-day high, at most {p['maxRunsPer30d']:g} "
                f"time{'' if p['maxRunsPer30d'] == 1 else 's'} in 30 days{each}. Sells each buy {exits}")
    if t.key == "buy_at_price":
        return (f"Buys {usd_text(p['usd'])} of {symbols[0]} once, when it closes at {price_text(p['price'])} or "
                f"lower. Sells it {exits}")
    if t.key == "take_profit":
        when = f"of your {_few(symbols)} shares when they close {p['risePct']:g}% above what you paid"
        if p["sellPct"] >= 100:
            return f"Sells all {when}."
        return f"Sells {p['sellPct']:g}% {when}, and again at each further {p['risePct']:g}% rise."
    return (f"Sells all your {_few(symbols)} shares when they close {p['trailPct']:g}% below their highest close "
            "since you've held them.")


# --- fills, lots and what you paid ---

@dataclass(frozen=True, slots=True)
class Fill:
    """One filled order (see the module's contract)."""

    id: str
    symbol: str
    side: Side
    qty: float
    price: float
    day: str
    lots: tuple[str, ...] = ()
    ref: tuple[str, float] | None = None


def fill_of(f: Mapping[str, Any]) -> Fill:
    """A Fill from its JSON form."""
    ref = f.get("ref")
    return Fill(id=str(f.get("id", "")), symbol=str(f["symbol"]), side="buy" if f["side"] == "buy" else "sell",
                qty=float(f["qty"] or 0), price=float(f["price"] or 0), day=str(f.get("day", "")),
                lots=tuple(str(i) for i in f.get("lots") or ()),
                ref=(str(ref[0]), float(ref[1])) if ref else None)


@dataclass(frozen=True, slots=True)
class Lot:
    """An open buy: `id` is its buy fill's id, `price` its fill price, `day` its order's New York date."""

    id: str
    symbol: str
    qty: float
    price: float
    day: str


def _q(x: float) -> float:
    """Shares to the billionth (the broker's precision)."""
    return round(x, 9)


def open_lots(fills: Iterable[Mapping[str, Any]], shares: Mapping[str, Any] | None = None) -> list[Lot]:
    """The open lots, oldest first, from a rule's fills (oldest first). A sell closes the lots it names (or, naming
    none, the symbol's lots) oldest first, as far as its filled shares go. With `shares` (the book's), each symbol's
    lots are then trimmed, newest first, to what the book holds."""
    return _open_lots([fill_of(f) for f in fills], shares)


def _open_lots(fills: Sequence[Fill], shares: Mapping[str, Any] | None) -> list[Lot]:
    left: dict[str, list[Any]] = {}  # buy fill id -> [symbol, qty, price, day]
    pos: dict[str, int] = {}  # buy fill id -> its place in `left`
    for f in fills:
        if f.qty <= 0:
            continue
        if f.side == "buy":
            pos.setdefault(f.id, len(pos))
            left[f.id] = [f.symbol, f.qty, f.price, f.day]
            continue
        # Only the lots a sell names, oldest first (a test's 10 years of fills would make a scan of every lot slow).
        named = sorted({i for i in f.lots if i in left}, key=pos.__getitem__) if f.lots else list(left)
        todo = f.qty
        for lot_id in named:
            if todo <= 0:
                break
            row = left[lot_id]
            if row[0] != f.symbol or row[1] <= 0:
                continue
            take = min(row[1], todo)
            row[1] -= take
            todo -= take
    lots = [Lot(i, s, _q(q), p, d) for i, (s, q, p, d) in left.items() if _q(q) > 0]
    if shares is None:
        return lots
    excess: dict[str, float] = {}
    for lot in lots:
        excess[lot.symbol] = excess.get(lot.symbol, 0.0) + lot.qty
    for sym in excess:
        excess[sym] = _q(excess[sym] - max(float(shares.get(sym) or 0), 0.0))
    kept: list[Lot] = []
    for lot in reversed(lots):
        cut = min(lot.qty, max(excess[lot.symbol], 0.0))
        excess[lot.symbol] -= cut
        if _q(lot.qty - cut) > 0:
            kept.append(Lot(lot.id, lot.symbol, _q(lot.qty - cut), lot.price, lot.day))
    return kept[::-1]


def holding_cost(fills: Iterable[Mapping[str, Any]], symbol: str | None = None) -> float | None:
    """What the shares still held cost a share: first in, first out over the fills (oldest first; only `symbol`'s,
    when given). None when they leave none."""
    book: list[list[float]] = []  # [qty, price], oldest first
    for f in map(fill_of, fills):
        if (symbol is not None and f.symbol != symbol) or f.qty <= 0:
            continue
        if f.side == "buy":
            book.append([f.qty, f.price])
            continue
        todo = f.qty
        while book and todo > 0:
            take = min(book[0][0], todo)
            book[0][0] -= take
            todo -= take
            if _q(book[0][0]) <= 0:
                book.pop(0)
    held = sum(q for q, _ in book)
    if _q(held) <= 0:
        return None
    return sum(q * p for q, p in book) / held


# --- splits ---

def record_split(sym_state: Mapping[str, Any], closes: Sequence[tuple[str, float]], as_of: str) -> list[dict[str, Any]]:
    """A symbol's split records (a copy), with a new one when `closes` put the day of its last look (`seen`)
    SPLIT_MOVE or more away from the close seen then: {day: that day, asOf, ratio: new / old, close: old}. Nothing new
    when that day is out of the closes' reach."""
    splits = [dict(s) for s in sym_state.get("splits") or ()]
    seen = sym_state.get("seen")
    if not seen:
        return splits
    day, old = str(seen[0]), float(seen[1])
    now = next((c for d, c in closes if d == day), None)
    if now is not None and old > 0 and now > 0 and abs(now / old - 1) >= SPLIT_MOVE - EPS:
        splits.append({"day": day, "asOf": str(as_of), "ratio": now / old, "close": old})
    return splits


def split_ratio(splits: Sequence[Mapping[str, Any]], day: str, price: float | None = None) -> float:
    """What a price from `day` is multiplied by to be in today's prices. With `price` (a lot's fill price), a lot
    from after a split's `day` and up to its `asOf` counts as before it when its price is nearer the old close; with
    no price, anything up to `asOf` does (a rule's own price)."""
    r = 1.0
    for s in splits:
        before = day <= s["day"]
        if not before and day <= s["asOf"]:
            if price is None:
                before = True
            elif price > 0:
                old = float(s["close"])
                before = abs(math.log(price * r / old)) <= abs(math.log(price * r / (old * float(s["ratio"]))))
        if before:
            r *= float(s["ratio"])
    return r


def _exit_prices(cost: float, params: Mapping[str, Any]) -> tuple[float, float | None]:
    """A lot's stop-loss price and take-profit price (None when off), from its price in today's prices."""
    stop = cost * (1 - float(params["stopLossPct"]) / 100)
    take = cost * (1 + float(params["takeProfitPct"]) / 100) if "takeProfitPct" in params else None
    return stop, take


def _paid(lots: Sequence[Lot], splits: Sequence[Mapping[str, Any]], together: bool) -> list[float]:
    """What each of a symbol's lots' exits are measured from, in today's prices (split ratios applied): its own price,
    or `together` (Buy the dip) the average paid a share."""
    ratios = [split_ratio(splits, lot.day, lot.price) for lot in lots]
    own = [lot.price * r for lot, r in zip(lots, ratios, strict=True)]
    if not together or len(lots) < 2:
        return own
    average = sum(lot.qty * lot.price for lot in lots) / sum(lot.qty / r for lot, r in zip(lots, ratios, strict=True))
    return [average] * len(lots)


def lot_views(rule: Mapping[str, Any], lots: Sequence[Lot], state: Mapping[str, Any]) -> list[dict[str, Any]]:
    """The open lots for the rule's page (StockRuleLot): what each was bought at, and the closes that sell it, in
    today's prices."""
    together = rule["template"] == "buy_the_dip"
    exits: dict[str, tuple[float, float | None]] = {}
    for sym in {lot.symbol for lot in lots}:
        mine = [lot for lot in lots if lot.symbol == sym]
        paid = _paid(mine, (state.get(sym) or {}).get("splits") or (), together)
        exits |= {lot.id: _exit_prices(cost, rule["params"]) for lot, cost in zip(mine, paid, strict=True)}
    return [{"symbol": lot.symbol, "qty": lot.qty, "buyPrice": lot.price, "boughtOn": lot.day,
             "stopPrice": round(exits[lot.id][0], 4),
             "takeProfitPrice": None if (take := exits[lot.id][1]) is None else round(take, 4)} for lot in lots]


# --- deciding ---

@dataclass(frozen=True, slots=True)
class RuleAction:
    """One trade a rule wants. A buy has `usd` and `ref` ([as_of, close]); a sell by a rule that buys has `qty` and
    `lots`; a sell by a sell-only rule has `pct` (of your shares, sized when sent)."""

    symbol: str
    side: Side
    usd: float | None = None
    qty: float | None = None
    lots: tuple[str, ...] | None = None
    pct: float | None = None
    label: str = ""
    why: str = ""
    ref: tuple[str, float] | None = None

    def to_json(self) -> dict[str, Any]:
        """The decision's action (POST /internal/decisions)."""
        return {"symbol": self.symbol, "side": self.side, "usd": self.usd, "qty": self.qty,
                "lots": None if self.lots is None else list(self.lots), "pct": self.pct, "label": self.label,
                "why": self.why, "ref": None if self.ref is None else list(self.ref)}


@dataclass(frozen=True, slots=True)
class RuleDecision:
    """The session's actions (none: nothing to trade) and the state to keep (JSON), always."""

    actions: tuple[RuleAction, ...]
    state: dict[str, Any]


def _cents(usd: float) -> float:
    return math.floor(usd * 100 + 1e-6) / 100


def _at_or_below(x: float, limit: float) -> bool:
    return x <= limit * (1 + EPS)


def _exit(sym: str, close: float, lots: Sequence[Lot], params: Mapping[str, Any],
          splits: Sequence[Mapping[str, Any]], together: bool) -> RuleAction | None:
    """One sell of every lot of the symbol at its stop-loss or take-profit (oldest MAX_LOTS). `together`: all of them
    or none, from the average paid."""
    hits: list[tuple[Lot, float, bool]] = []  # (lot, what it's measured from in today's prices, at its stop-loss)
    lots = [lot for lot in lots if lot.price > 0]  # else no price to measure from
    for lot, cost in zip(lots, _paid(lots, splits, together), strict=True):
        stop, take = _exit_prices(cost, params)
        if _at_or_below(close, stop):
            hits.append((lot, cost, True))
        elif take is not None and _at_or_below(take, close):
            hits.append((lot, cost, False))
    hits = hits[:MAX_LOTS]
    qty = _q(sum(lot.qty for lot, _, _ in hits))
    if not hits or qty * close < MIN_LEG_USD:
        return None
    stops = sum(1 for _, _, s in hits if s)
    takes = len(hits) - stops
    label = "stop-loss" if not takes else "take-profit" if not stops else "stop-loss and take-profit"
    if len(hits) == 1 or together:
        cost = hits[0][1]
        where = "below" if stops else "above"
        paid = "it was bought at" if len(hits) == 1 else "average paid"
        why = f"{sym} closed at {price_text(close)}, {_pct(abs(close / cost - 1))} {where} the {price_text(cost)} " \
              f"{paid}."
    else:
        parts = []
        if stops:
            parts.append(f"{stops} of its buys at or past the {params['stopLossPct']:g}% stop-loss")
        if takes:
            parts.append(f"{takes}{'' if stops else ' of its buys'} at or past the {params['takeProfitPct']:g}% "
                         "take-profit")
        why = f"{sym} closed at {price_text(close)}, with {' and '.join(parts)}."
    return RuleAction(sym, "sell", qty=qty, lots=tuple(lot.id for lot, _, _ in hits), label=label, why=why)


def _buy(sym: str, usd: float, close: float, as_of: str, label: str, why: str) -> RuleAction:
    return RuleAction(sym, "buy", usd=usd, label=label, why=why, ref=(as_of, close))


def _dip(sym: str, bars: Sequence[tuple[str, float]], s: dict[str, Any], p: Mapping[str, Any],
         fills: Sequence[Fill], cash: float, room: float, as_of: str) -> RuleAction | None:
    """Buy the dip: a dip begins at a close dropPct below the lookback's high; buy n+1 comes at dropPct + n x
    furtherDropPct below it (n: filled buys since the dip began), and none after a sale at a loss; it ends on a close
    above the high, or when its start is out of the closes' reach."""
    back, close = int(p["lookbackDays"]), bars[-1][1]
    days = [d for d, _ in bars]
    dip, high = s.get("dip"), 0.0
    if dip is not None:
        if dip["from"] not in days:
            dip = None
        else:
            i = days.index(dip["from"])
            high = max(c for _, c in bars[max(0, i - back):i + 1])
            if close > high:
                dip = None
    if dip is None:
        high = max(c for _, c in bars[-(back + 1):])
        if _at_or_below(close, high * (1 - p["dropPct"] / 100)):
            dip = {"from": as_of, "startCash": _cents(cash)}
    if dip is None:
        s.pop("dip", None)
        return None
    s["dip"] = dip
    buys = [f for f in fills if f.side == "buy" and f.symbol == sym and f.day > dip["from"]]
    fall = 1 - close / high
    if fall < (p["dropPct"] + len(buys) * p["furtherDropPct"]) / 100 - EPS:
        return None
    if _sold_at_a_loss(sym, fills, dip["from"], s.get("splits") or ()):
        return None
    start = float(dip["startCash"])
    spent = sum(f.qty * f.price for f in buys)
    usd = _cents(min(start * p["buyPctOfCash"] / 100, start * p["maxPctOfCash"] / 100 - spent, room))
    if usd < MIN_LEG_USD:
        return None
    why = (f"{sym} closed at {price_text(close)}, {_pct(fall)} below its high of {price_text(high)} over the last "
           f"{_days(back)}.")
    if buys:
        why += f" Buy {len(buys) + 1} of this dip."
    return _buy(sym, usd, close, as_of, LABELS["buy_the_dip"], why)


def _sold_at_a_loss(sym: str, fills: Sequence[Fill], since: str, splits: Sequence[Mapping[str, Any]]) -> bool:
    """Whether the rule sold the symbol after `since` for less than the average paid for the lots it sold, as they were
    before that sale (an earlier one may have filled in part): a stop-loss."""
    for i, f in enumerate(fills):
        if f.side != "sell" or f.symbol != sym or f.day <= since:
            continue
        lots = [lot for lot in _open_lots(fills[:i], None) if lot.id in f.lots]
        if lots and f.price * split_ratio(splits, f.day, f.price) < _paid(lots, splits, True)[0]:
            return True
    return False


def _drop(sym: str, bars: Sequence[tuple[str, float]], p: Mapping[str, Any], fills: Sequence[Fill], room: float,
          as_of: str) -> RuleAction | None:
    """Price drop: a close dropPct below the highest close of the window (only closes from its last buy's day on),
    at most maxRunsPer30d filled buys in 30 days."""
    buys = [f for f in fills if f.side == "buy" and f.symbol == sym]
    after = (date.fromisoformat(as_of) - timedelta(days=RUNS_DAYS)).isoformat()
    if sum(1 for f in buys if f.day > after) >= p["maxRunsPer30d"]:
        return None
    window = bars[-(int(p["windowDays"]) + 1):]
    if buys:
        last = max(f.day for f in buys)
        window = [(d, c) for d, c in window if d >= last]
    if not window:
        return None
    close, high = bars[-1][1], max(c for _, c in window)
    fall = 1 - close / high
    if fall < p["dropPct"] / 100 - EPS:
        return None
    usd = _cents(min(float(p["usd"]), room))
    if usd < MIN_LEG_USD:
        return None
    why = (f"{sym} closed at {price_text(close)}, {_pct(fall)} below its high of {price_text(high)} within "
           f"{_days(p['windowDays'])}.")
    return _buy(sym, usd, close, as_of, LABELS["price_drop"], why)


def _at_price(sym: str, close: float, s: Mapping[str, Any], p: Mapping[str, Any], fills: Sequence[Fill],
              room: float, as_of: str, since: str) -> RuleAction | None:
    """Buy at a price: once (no filled buy yet), at a close at or below the price (split-adjusted)."""
    if any(f.side == "buy" for f in fills):
        return None
    price = float(p["price"]) * split_ratio(s.get("splits") or (), since)
    if not _at_or_below(close, price):
        return None
    usd = _cents(min(float(p["usd"]), room))
    if usd < MIN_LEG_USD:
        return None
    why = f"{sym} closed at {price_text(close)}, at or below the {price_text(price)} you picked."
    return _buy(sym, usd, close, as_of, LABELS["buy_at_price"], why)


def _sells_yours(t: Template, sym: str, bars: Sequence[tuple[str, float]], s: dict[str, Any], seen_day: str | None,
                 p: Mapping[str, Any], fills: Sequence[Fill], yours: Mapping[str, Any],
                 as_of: str) -> RuleAction | None:
    """Take profit and Trailing stop, on your own shares of the symbol."""
    mine = yours.get(sym) or {}
    held, close = float(mine.get("qty") or 0), bars[-1][1]
    if held * close < MIN_LEG_USD:
        s.pop("from", None)
        return None
    gap = seen_day not in ((bars[-2][0] if len(bars) > 1 else None), as_of)
    if "from" not in s or (gap and t.key == "trailing_stop"):
        s["from"] = as_of
    since = s["from"]
    if t.key == "trailing_stop":
        high = max(c for d, c in bars if d >= since)
        fall = 1 - close / high
        if fall < p["trailPct"] / 100 - EPS:
            return None
        why = (f"{sym} closed at {price_text(close)}, {_pct(fall)} below {price_text(high)}, its highest close since "
               f"{_day_text(max(since, bars[0][0]))}.")
        return RuleAction(sym, "sell", pct=100, label=LABELS["trailing_stop"], why=why)
    paid = mine.get("paid")
    if not paid or float(paid) <= 0 or any(str(x.get("asOf") or "") >= since for x in s.get("splits") or ()):
        return None  # after a split in this holding, what you paid is in the old prices: wait
    paid = float(paid)
    sales = [f.price for f in fills if f.side == "sell" and f.symbol == sym and f.day > since]
    last = sales[-1] if sales else None
    ref = max(paid, last or 0.0)
    if close < ref * (1 + p["risePct"] / 100) * (1 - EPS):
        return None
    pct = p["sellPct"]
    if held * close * pct / 100 < MIN_LEG_USD:
        return None
    why = f"{sym} closed at {price_text(close)}, {_pct(close / paid - 1)} above the {price_text(paid)} you paid"
    why += "." if last is None or last <= paid else f", and above the {price_text(last)} it last sold at."
    return RuleAction(sym, "sell", pct=pct, label=LABELS["take_profit"], why=why)


def decide(rule: Mapping[str, Any], closes: Mapping[str, Sequence[Sequence[Any]]], state: Mapping[str, Any],
           facts: Mapping[str, Any], as_of: str | date) -> RuleDecision:
    """One session's decision for a rule (see the module's contract). For each symbol with a close on `as_of`:
    splits first, then exits (rules that buy: the lots at their stop-loss or take-profit, in one sell), then the
    template's own trade. At most one action per symbol; buys together stay within the rule's cash."""
    t, symbols, p = _check(rule.get("template"), rule.get("symbols"), rule.get("params"))
    day, since = str(as_of), str(rule.get("since") or "")
    fills = [fill_of(f) for f in facts.get("fills") or ()]
    cash = max(float(facts.get("cash") or 0), 0.0)
    room = cash
    lots = _open_lots(fills, facts.get("shares")) if t.buys else []
    new: dict[str, Any] = copy.deepcopy(dict(state))
    actions: list[RuleAction] = []
    for sym in dict.fromkeys([*symbols, *(lot.symbol for lot in lots)]):
        bars = [(str(d), float(c)) for d, c in closes.get(sym) or () if str(d) <= day and float(c) > 0][-SESSIONS:]
        if not bars or bars[-1][0] != day:
            continue
        old = state.get(sym) or {}
        seen_day = str(old["seen"][0]) if old.get("seen") else None
        s = copy.deepcopy(dict(old))
        splits = record_split(old, bars, day)
        if splits:
            s["splits"] = splits
        close = bars[-1][1]
        action: RuleAction | None = None
        if t.buys:
            action = _exit(sym, close, [lot for lot in lots if lot.symbol == sym], p, splits,
                           t.key == "buy_the_dip")
            if action is None and sym in symbols:
                if t.key == "buy_the_dip":
                    action = _dip(sym, bars, s, p, fills, cash, room, day)
                elif t.key == "price_drop":
                    action = _drop(sym, bars, p, fills, room, day)
                else:
                    action = _at_price(sym, close, s, p, fills, room, day, since)
        else:
            action = _sells_yours(t, sym, bars, s, seen_day, p, fills, facts.get("yours") or {}, day)
        s["seen"] = [day, close]
        new[sym] = s
        if action is not None:
            actions.append(action)
            if action.side == "buy" and action.usd is not None:
                room -= action.usd
    return RuleDecision(tuple(actions), new)
