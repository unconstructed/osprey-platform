"""Test it first: a customer's own stock mix on real past daily prices, in a Nautilus `BacktestEngine`.

The same `stock_mix.decide()` the live engine calls decides after each session's close, from the book at that close.
Its trades go in at the next session's open: sells first, buys once the sells have filled. Costs are placeholders
(lab config/costs_stocks.yaml): 5 bp a side, 1 bp for the big index funds. A stock is booked as a synthetic
currency pair, as Nautilus's Equity holds whole shares only.

The test covers the last 10 years, or less when a holding (or the S&P 500's own warm-up) is younger; under a year
is refused with a reason the customer sees. Runs in engine-stocks' worker thread: rc9 can't run a backtest inside a
LiveNode callback."""

from __future__ import annotations

import math
from collections import deque
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

from nautilus_trader.backtest import BacktestEngine
from nautilus_trader.common import CacheConfig, LoggerConfig, LogLevel
from nautilus_trader.config import BacktestEngineConfig, StrategyConfig
from nautilus_trader.execution import MakerTakerFeeModel
from nautilus_trader.model import (
    AccountType,
    Bar,
    BarType,
    Currency,
    CurrencyPair,
    CurrencyType,
    InstrumentId,
    Money,
    OmsType,
    OrderSide,
    Price,
    Quantity,
    QuoteTick,
    Symbol,
    TraderId,
    Venue,
)
from nautilus_trader.trading import Strategy
from osprey_strategies import stock_mix

START_USD = 10_000.0
YEARS = 10
WARM_UP = stock_mix.TREND_SESSIONS + stock_mix.RELEASE_SESSIONS  # S&P 500 closes before the first test session
SPY_SESSIONS = 240  # the closes decide() gets, live and here (the drop guard's release needs 219)
SESSIONS = YEARS * 252 + 300  # what engine-stocks asks the API for: 10 years and the warm-up, with room
MIN_DAYS = 365  # a test covers at least a year after the warm-up
FEE_BPS = 5.0  # placeholder costs a side (lab config/costs_stocks.yaml; Alpaca's 0.3 bp sell fee left out)
INDEX_FEE_BPS = 1.0
INDEX_FUNDS = frozenset(("SPY", "QQQ", "DIA"))
PRICE_DP = 4  # prices adjusted for splits and dividends have more than cents
SIZE_DP = 9  # shares in billionths, as Alpaca
VENUE = Venue("SIM")
USD = Currency.from_str("USD")
NS = 1_000_000_000
OPEN_UTC = timedelta(hours=14, minutes=30)  # a session's times only order events: 9:30 and 16:00 New York in winter
CLOSE_UTC = timedelta(hours=21)
BIG = Quantity.from_str("1000000000.000000000")  # bar volume and quote size: never the limit
CHUNK = 252  # sessions of data handed to the engine at a time


class TestError(Exception):
    """A test that can't run, with the reason the customer sees (e.g. not enough history)."""

    __test__ = False  # not a pytest class


@dataclass(frozen=True, slots=True)
class Day:
    """One session's bar, adjusted for splits and dividends."""

    day: date
    open: float
    high: float
    low: float
    close: float


def parse_bars(raw: Mapping[str, Sequence[Sequence[Any]]]) -> dict[str, list[Day]]:
    """The API's daily bars ({SYM: [[date, open, high, low, close], ...]}) as Days, oldest first. Prices are rounded
    to PRICE_DP places here, so the backtest and any reference see the same numbers."""
    out: dict[str, list[Day]] = {}
    for sym, rows in raw.items():
        days = {}
        for row in rows:
            d = date.fromisoformat(str(row[0]))
            o, h, lo, c = (round(float(x), PRICE_DP) for x in row[1:5])
            if min(o, h, lo, c) <= 0 or not all(math.isfinite(x) for x in (o, h, lo, c)):
                continue  # a broken bar: the session is filled from the one before
            days[d] = Day(d, o, max(o, h, lo, c), min(o, h, lo, c), c)
        out[sym] = [days[d] for d in sorted(days)]
    return out


def fee_of(symbol: str) -> float:
    return (INDEX_FEE_BPS if symbol in INDEX_FUNDS else FEE_BPS) / 10_000


def _months(first: date, last: date) -> str:
    n = round((last - first).days / 30.44)
    return "less than a month" if n < 1 else "1 month" if n == 1 else f"{n} months"


def _years_before(d: date, years: int) -> date:
    try:
        return d.replace(year=d.year - years)
    except ValueError:  # 29 February
        return d.replace(year=d.year - years, day=28)


@dataclass
class Plan:
    """What a test runs on: its sessions, each symbol's open and close on each (a missing session repeats the close
    before it), and the S&P 500's closes before the first session."""

    settings: dict[str, Any]
    symbols: list[str]  # the holdings, BIL when gain protection may use it, and SPY
    sessions: list[date]
    opens: dict[str, list[float]]
    closes: dict[str, list[float]]
    warm_up: list[float]  # SPY closes before sessions[0], oldest first
    short: list[tuple[str, date]]  # symbols that made the test shorter than 10 years, with their first price
    bars: dict[str, list[Day]] = field(repr=False, default_factory=dict)  # the filled bars, per session


def prepare(settings: Mapping[str, Any], bars: Mapping[str, Sequence[Day]], end: date) -> Plan:
    """Picks the test's sessions and lines up every symbol's prices on them. Raises TestError with the customer's
    reason when a symbol has no prices or the test would cover under a year. Pure."""
    s = stock_mix.validate_stock_settings(settings)
    holdings = [h["symbol"] for h in s["holdings"]]
    extra = [stock_mix.TBILL] if s["protectPct"] else []
    symbols = list(dict.fromkeys([*holdings, *extra, stock_mix.BENCHMARK]))
    mine = {sym: [b for b in bars.get(sym, ()) if b.day <= end] for sym in symbols}
    for sym in symbols:
        if not mine[sym]:
            raise TestError(f"Not enough history: {sym} has no prices here.")
    spy = mine[stock_mix.BENCHMARK]
    calendar = [b.day for b in spy]
    last = calendar[-1]
    want = _years_before(last, YEARS)
    first = {sym: mine[sym][0].day for sym in symbols}
    # The earliest start each symbol allows: its first price, and for SPY the end of its warm-up.
    allows = {sym: first[sym] for sym in symbols}
    allows[stock_mix.BENCHMARK] = calendar[WARM_UP] if len(calendar) > WARM_UP else date.max
    start = max(want, *allows.values())
    i0 = next((i for i, d in enumerate(calendar) if d >= start), len(calendar))
    if i0 >= len(calendar) or (last - calendar[i0]).days < MIN_DAYS:
        sym = max(symbols, key=lambda x: (allows[x], x == stock_mix.BENCHMARK))
        raise TestError(f"Not enough history: {sym} has only {_months(first[sym], last)} of prices here.")
    sessions = calendar[i0:]
    filled: dict[str, list[Day]] = {}
    for sym in symbols:
        by_day = {b.day: b for b in mine[sym]}
        prev = [b for b in mine[sym] if b.day <= sessions[0]][-1]
        row = []
        for d in sessions:
            b = by_day.get(d)
            if b is None:
                b = Day(d, prev.close, prev.close, prev.close, prev.close)
            row.append(b)
            prev = b
        filled[sym] = row
    short = sorted(((sym, first[sym]) for sym in symbols if allows[sym] > want), key=lambda x: (x[1], x[0]))
    return Plan(
        settings=s,
        symbols=symbols,
        sessions=sessions,
        opens={sym: [b.open for b in filled[sym]] for sym in symbols},
        closes={sym: [b.close for b in filled[sym]] for sym in symbols},
        warm_up=[b.close for b in spy[:i0]],
        short=short,
        bars=filled,
    )


def book_view(shares: Mapping[str, float], cash: float, closes: Mapping[str, float]) -> tuple[dict[str, float], float]:
    """The book as the API shows it to decide(): each holding's weight (6 places) and the value in cents."""
    value = cash + sum(q * closes[sym] for sym, q in shares.items() if q > 0)
    if value <= 0:
        return {}, 0.0
    weights = {sym: round(q * closes[sym] / value, 6) for sym, q in sorted(shares.items()) if q > 0}
    return weights, round(value, 2)


def size_buys(buys: Sequence[tuple[str, float]], cash: float, prices: Mapping[str, float]) -> dict[str, float]:
    """Shares to buy for each (symbol, USD) leg, scaled down so the legs and their costs fit in the cash (a cent a
    leg kept back for the costs' rounding), in whole billionths. Legs under $1 are skipped."""
    cost = sum(usd * (1 + fee_of(sym)) for sym, usd in buys)
    room = max(cash - 0.01 * len(buys), 0.0)
    scale = min(1.0, room / cost) if cost > 0 else 0.0
    out: dict[str, float] = {}
    for sym, usd in buys:
        qty = math.floor(usd * scale / prices[sym] * 10**SIZE_DP) / 10**SIZE_DP
        if qty * prices[sym] >= stock_mix.MIN_LEG_USD:
            out[sym] = qty
    return out


def _f(x: Any) -> float:
    return float(x.as_decimal())  # via the exact decimal, as the crypto engine


def _ns(d: date, offset: timedelta) -> int:
    return int((datetime(d.year, d.month, d.day, tzinfo=UTC) + offset).timestamp()) * NS


class MixTestStrategy(Strategy):
    """Decides after each session's close with decide(), on the book at that close; trades at the next open."""

    def __new__(cls, *_args: Any, **_kwargs: Any) -> MixTestStrategy:
        return super().__new__(cls, StrategyConfig())  # type: ignore[call-arg]  # the native class takes a config

    def __init__(self, plan: Plan, codes: Mapping[str, str]) -> None:
        super().__init__(StrategyConfig())
        self.plan = plan
        self.ids = {sym: InstrumentId.from_str(f"{code}-USD.{VENUE}") for sym, code in codes.items()}
        self.currencies = {sym: Currency.from_str(code) for sym, code in codes.items()}
        self.symbol_of = {str(iid): sym for sym, iid in self.ids.items()}
        self.spy: deque[float] = deque(plan.warm_up[-SPY_SESSIONS:], maxlen=SPY_SESSIONS)
        self.close: dict[str, float] = {}
        self.decide_state: dict[str, Any] = {}  # decide()'s state (`state` is Nautilus's)
        self.pending: dict[str, float] | None = None  # targets waiting for the next open
        self.buys: list[tuple[str, float]] = []  # buy legs waiting for the sells
        self.selling: set[Any] = set()
        self.decisions: list[tuple[str, dict[str, float], str]] = []  # (session, targets, reason)
        self.values: list[float] = []  # the book's value at each session's close, before its decision
        self.fills = 0
        self.problems: list[str] = []  # refused orders
        self.errors: list[str] = []  # exceptions in this strategy's own steps
        self.i = 0

    def on_start(self) -> None:
        self.subscribe_bars([BarType.from_str(f"{iid}-1-DAY-LAST-EXTERNAL") for iid in self.ids.values()])
        self._alert("close", 0)

    def _alert(self, kind: str, i: int) -> None:
        offset = (CLOSE_UTC if kind == "close" else OPEN_UTC) + timedelta(seconds=1)
        at = datetime.fromtimestamp(_ns(self.plan.sessions[i], offset) / NS, UTC)
        self.clock.set_time_alert(f"{kind}-{i}", at, callback=self._on_close if kind == "close" else self._on_open)

    def on_bar(self, bar: Any) -> None:
        self.close[self.symbol_of[str(bar.bar_type.instrument_id)]] = _f(bar.close)

    def _book(self) -> tuple[dict[str, float], float]:
        account = self.portfolio.account(VENUE)
        if account is None:
            return {}, START_USD
        shares = {}
        for sym, cur in self.currencies.items():
            total = account.balance_total(cur)
            if total is not None and _f(total) > 0:
                shares[sym] = _f(total)
        cash = account.balance_total(USD)
        return shares, _f(cash) if cash is not None else 0.0

    def _on_close(self, _event: Any) -> None:
        try:
            self._decide()
        except Exception as exc:  # Nautilus would swallow it: the test fails instead
            self.errors.append(repr(exc))

    def _decide(self) -> None:
        i = self.i
        day = self.plan.sessions[i]
        self.spy.append(self.close[stock_mix.BENCHMARK])
        shares, cash = self._book()
        weights, value = book_view(shares, cash, self.close)
        self.values.append(cash + sum(q * self.close[s] for s, q in shares.items()))
        decision = stock_mix.decide(list(self.spy), self.plan.settings, self.decide_state, weights, value, day)
        self.decide_state = decision.state
        self.pending = decision.targets
        if decision.targets is not None and decision.reason is not None:
            self.decisions.append((day.isoformat(), dict(decision.targets), decision.reason))
        now = self.clock.timestamp_ns()
        self.cache.purge_closed_orders(now)  # 10 years of orders would hold on to a lot of memory
        self.cache.purge_closed_positions(now)
        self.cache.purge_account_events(now)
        if i + 1 < len(self.plan.sessions):
            self.i = i + 1
            self._alert("open", i + 1)
            self._alert("close", i + 1)

    def _price(self, sym: str) -> float:
        quote = self.cache.quote(self.ids[sym])  # this session's opening quote
        if quote is None:
            raise RuntimeError(f"no opening price for {sym}")
        return _f(quote.ask_price)

    def _on_open(self, _event: Any) -> None:
        try:
            self._trade()
        except Exception as exc:  # Nautilus would swallow it: the test fails instead
            self.errors.append(repr(exc))

    def _trade(self) -> None:
        targets, self.pending = self.pending, None
        if targets is None:
            return
        shares, cash = self._book()
        prices = {sym: self._price(sym) for sym in self.plan.symbols}
        legs = stock_mix.plan_legs(targets, shares, prices, cash)
        self.buys = [(leg.symbol, leg.usd) for leg in legs if leg.side == "buy"]
        self.selling = set()
        for leg in legs:
            if leg.side == "sell" and leg.qty is not None:
                order = self._market(leg.symbol, OrderSide.SELL, leg.qty)
                self.selling.add(order.client_order_id)
        if not self.selling:
            self._buy()

    def _buy(self) -> None:
        buys, self.buys = self.buys, []
        if not buys:
            return
        _, cash = self._book()
        prices = {sym: self._price(sym) for sym, _ in buys}
        for sym, qty in size_buys(buys, cash, prices).items():
            self._market(sym, OrderSide.BUY, qty)

    def _market(self, sym: str, side: OrderSide, qty: float) -> Any:
        order = self.order_factory.market(self.ids[sym], side, Quantity.from_str(f"{qty:.{SIZE_DP}f}"))
        self.submit_order(order)
        return order

    def _done(self, client_order_id: Any) -> None:
        if client_order_id in self.selling:
            self.selling.discard(client_order_id)
            if not self.selling:
                try:
                    self._buy()
                except Exception as exc:  # as _on_open
                    self.errors.append(repr(exc))

    def on_order_filled(self, event: Any) -> None:
        self.fills += 1
        order = self.cache.order(event.client_order_id)
        if order is None or order.is_closed:
            self._done(event.client_order_id)

    def on_order_denied(self, event: Any) -> None:
        self.problems.append(f"denied: {event.reason}")
        self._done(event.client_order_id)

    def on_order_rejected(self, event: Any) -> None:
        self.problems.append(f"rejected: {event.reason}")
        self._done(event.client_order_id)


def _codes(symbols: Sequence[str]) -> dict[str, str]:
    """A synthetic currency per symbol, by position (S00X, S01X, ...): codes that can't clash with one Nautilus
    already knows (AVA plus X would be the AVAX coin), registered once per process with 9 decimals."""
    codes = {}
    for i, sym in enumerate(symbols):
        code = f"S{i:02d}X"
        Currency.register(Currency(code, SIZE_DP, 0, code, CurrencyType.CRYPTO))
        codes[sym] = code
    return codes


def _data(plan: Plan, ids: Mapping[str, InstrumentId], first: int, stop: int) -> list[Any]:
    """Sessions [first, stop) as Nautilus data: each symbol's opening quote (what orders at the open fill at) and its
    daily bar (stamped at the open, known at the close)."""
    out: list[Any] = []
    for sym in plan.symbols:
        iid = ids[sym]
        bar_type = BarType.from_str(f"{iid}-1-DAY-LAST-EXTERNAL")
        for b in plan.bars[sym][first:stop]:
            o, h, lo, c = (Price.from_str(f"{x:.{PRICE_DP}f}") for x in (b.open, b.high, b.low, b.close))
            t_open, t_close = _ns(b.day, OPEN_UTC), _ns(b.day, CLOSE_UTC)
            out.append(QuoteTick(iid, o, o, BIG, BIG, t_open, t_open))
            out.append(Bar(bar_type, o, h, lo, c, BIG, t_open, t_close))
    return out


def backtest(plan: Plan) -> MixTestStrategy:
    """Runs the plan through a BacktestEngine and returns the strategy, with its decisions, values and fills. The
    data goes in a year at a time and the cache keeps only the newest bars, so memory stays flat over 10 years."""
    codes = _codes(plan.symbols)
    engine = BacktestEngine(
        BacktestEngineConfig(
            trader_id=TraderId("BACKTEST-001"),
            logging=LoggerConfig(stdout_level=LogLevel.ERROR, bypass_logging=True),
            cache=CacheConfig(tick_capacity=2, bar_capacity=2),
        )
    )
    try:
        strategy = MixTestStrategy(plan, codes)
        fee = Decimal(str(FEE_BPS / 10_000))
        index_fee = Decimal(str(INDEX_FEE_BPS / 10_000))
        overrides = {strategy.ids[s]: (index_fee, index_fee) for s in plan.symbols if s in INDEX_FUNDS}
        engine.add_venue(
            VENUE,
            OmsType.NETTING,
            AccountType.CASH,
            [Money(START_USD, USD)],
            fee_model=MakerTakerFeeModel(fee, fee, overrides),
            bar_execution=False,  # fills come from each session's opening quote
        )
        price = Price.from_str(f"{10**-PRICE_DP:.{PRICE_DP}f}")
        size = Quantity.from_str(f"{10**-SIZE_DP:.{SIZE_DP}f}")
        for sym in plan.symbols:
            code = codes[sym]
            engine.add_instrument(
                CurrencyPair(strategy.ids[sym], Symbol(f"{code}-USD"), Currency.from_str(code), USD, PRICE_DP,
                             SIZE_DP, price, size, 0, 0)
            )
        engine.add_strategy(strategy)
        n = len(plan.sessions)
        for first in range(0, n, CHUNK):
            engine.add_data(_data(plan, strategy.ids, first, first + CHUNK))
            if first + CHUNK < n:
                engine.run(streaming=True)
                engine.clear_data()
        engine.run(end=_ns(plan.sessions[-1], CLOSE_UTC + timedelta(seconds=2)))
    finally:
        engine.dispose()
    return strategy


def _drop(days: Sequence[date], values: Sequence[float]) -> tuple[float, date, date]:
    """The worst fall from a high, as a positive percent, with the high's and the low's sessions."""
    worst, frm, to = 0.0, days[0], days[0]
    peak, peak_day = values[0], days[0]
    for d, v in zip(days, values, strict=True):
        if v > peak:
            peak, peak_day = v, d
        fall = (peak - v) / peak if peak > 0 else 0.0
        if fall > worst:
            worst, frm, to = fall, peak_day, d
    return worst * 100, frm, to


def _measures(days: Sequence[date], values: Sequence[float], years: float) -> dict[str, Any]:
    end = values[-1]
    pct, frm, to = _drop(days, values)
    yearly = ((end / values[0]) ** (1 / years) - 1) * 100 if end > 0 else -100.0
    return {
        "endUsd": round(end, 2),
        "yearlyPct": round(yearly, 2),
        "worstDropPct": round(min(max(pct, 0.0), 100.0), 2),
        "worstDropFrom": frm.isoformat(),
        "worstDropTo": to.isoformat(),
    }


def sp500_values(plan: Plan) -> list[float]:
    """The S&P 500 (SPY) bought with the start money at the second session's open, as the mix's first trades, with
    1 bp in, and held."""
    opens, closes = plan.opens[stock_mix.BENCHMARK], plan.closes[stock_mix.BENCHMARK]
    units = START_USD * (1 - fee_of(stock_mix.BENCHMARK)) / opens[1]
    return [START_USD] + [units * c for c in closes[1:]]


def weekly(days: Sequence[date]) -> list[int]:
    """The chart's sessions: the first, the last of each week, and the last."""
    out = []
    for i, d in enumerate(days):
        if i == 0 or i == len(days) - 1 or d.isocalendar()[:2] != days[i + 1].isocalendar()[:2]:
            out.append(i)
    return out


def result_of(plan: Plan, values: Sequence[float], trades: int) -> dict[str, Any]:
    """StockTestResult (packages/shared/src/api.ts) from the mix's value at each session's close."""
    days = plan.sessions
    years = (days[-1] - days[0]).days / 365.25
    sp500 = sp500_values(plan)
    return {
        "from": days[0].isoformat(),
        "to": days[-1].isoformat(),
        "years": round(years, 2),
        "startUsd": START_USD,
        "mix": _measures(days, values, years),
        "sp500": _measures(days, sp500, years),
        "points": [
            {"at": days[i].isoformat(), "mix": round(values[i], 2), "sp500": round(sp500[i], 2)} for i in weekly(days)
        ],
        "shortHistory": [{"symbol": sym, "since": since.isoformat()} for sym, since in plan.short],
        "trades": trades,
        "costBps": FEE_BPS,
    }


def run_test(settings: Mapping[str, Any], bars: Mapping[str, Sequence[Day]], end: date) -> dict[str, Any]:
    """Test it first for these settings on these daily bars, up to `end`: the result the API stores. Raises TestError
    (shown to the customer) when it can't run, and ValueError for settings decide() refuses."""
    plan = prepare(settings, bars, end)
    strategy = backtest(plan)
    if strategy.errors or len(strategy.values) != len(plan.sessions):
        raise RuntimeError(f"the backtest failed after {len(strategy.values)} of {len(plan.sessions)} sessions: "
                           f"{strategy.errors[:1]}")
    return result_of(plan, strategy.values, strategy.fills)
