"""The one Nautilus `Strategy` of the engine, used live and in the parity backtest.

Every 5 minutes (a timer, `GRACE_S` after each bar's end) it closes the bars of all its coins, calls the placeholder
strategy's `decide()` with the default settings, trades the model account to the new targets with market orders
(sells first, buys once the sells are done), and hands signals and the model-account status to the outbox.

On the same bars it decides for every customer on their own settings (desk.py): at each bar close, and every few
seconds for a subscription that is new or has new settings. Your own mix has no model account: its engine only
decides for customers."""

from __future__ import annotations

from collections import deque
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from decimal import ROUND_DOWN, Decimal
from typing import Any, Protocol

from nautilus_trader.config import StrategyConfig
from nautilus_trader.model import BarType, Currency, InstrumentId, OrderSide, Quantity, Venue
from nautilus_trader.trading import Strategy
from osprey_strategies import Bar, StrategyEntry

from .api import build_signals, status_body
from .bars import GRACE_S, STEP, BarBook, closed_boundary
from .desk import Desk
from .version import strategy_version

VENUE = Venue("COINBASE")
USD = Currency.from_str("USD")
FEE_RATE = 0.003  # placeholder for Base swap costs, as the API's fills
MIN_ORDER_USD = 1.0
DESK_EVERY_S = 5  # how often it looks for a new subscription or new settings between bar closes
BUY_CASH_SHARE = 0.99  # buys spend at most this share of the cash: room for the fee and a price tick up


def instrument_id(coin: str) -> InstrumentId:
    return InstrumentId.from_str(f"{coin}-USD.{VENUE}")


def bar_type(coin: str) -> BarType:
    return BarType.from_str(f"{instrument_id(coin)}-5-MINUTE-LAST-EXTERNAL")


class Sink(Protocol):
    def add_signals(self, signals: list[dict[str, Any]]) -> None: ...
    def set_status(self, body: dict[str, Any]) -> None: ...
    def work(self) -> tuple[int, list[dict[str, Any]]]: ...
    def add_decisions(self, decisions: list[dict[str, Any]]) -> None: ...


def plan_orders(
    targets: Mapping[str, float], held: Mapping[str, float], cash: float, prices: Mapping[str, float]
) -> tuple[dict[str, float], dict[str, float]]:
    """Coin quantities to sell and USD amounts to buy to reach `targets` (shares of the account's value).
    Legs under 1 USD are skipped; a target of 0 sells everything held."""
    value = cash + sum(q * prices[c] for c, q in held.items() if c in prices)
    sells: dict[str, float] = {}
    buys: dict[str, float] = {}
    for coin, share in targets.items():
        price = prices.get(coin)
        if not price:
            continue
        have = held.get(coin, 0.0)
        diff = share * value - have * price
        if diff <= -MIN_ORDER_USD:
            sells[coin] = have if share == 0 else min(have, -diff / price)
        elif diff >= MIN_ORDER_USD:
            buys[coin] = diff
    return sells, buys


def _float(x: Any) -> float:
    return float(x.as_decimal())  # via the exact decimal, so live, backtest and decide() see the same floats


class ModelAccountStrategy(Strategy):
    def __new__(cls, *_args: Any, **_kwargs: Any) -> ModelAccountStrategy:
        return super().__new__(cls, StrategyConfig())  # type: ignore[call-arg]  # the native class takes a config

    def __init__(
        self,
        entry: StrategyEntry,
        book: BarBook,
        sink: Sink | None = None,
        settings: Mapping[str, Any] | None = None,
        start_usd: float = 10_000.0,
    ) -> None:
        super().__init__(StrategyConfig())
        self.entry = entry
        self.slug = entry.spec.slug
        self.book = book
        self.sink = sink
        self.settings = dict(settings or {})  # the model account runs the defaults; the parity test may pass others
        self.model = not entry.spec.own  # your own mix has no model account: only customers' own settings
        self.desk = Desk(entry)
        self.decide_state: dict[str, Any] = {}  # decide()'s own state (`state` is Nautilus's)
        self.targets: dict[str, float] = dict.fromkeys(entry.spec.coins, 0.0)
        self.decided_start: int | None = None
        self.decisions: deque[tuple[int, dict[str, float], str]] = deque(maxlen=1000)  # (now, targets, reason)
        self.start_usd = start_usd
        self.started_at: datetime | None = None
        self.peak = start_usd
        self.max_drawdown_pct = 0.0
        self.pending_sells: set[Any] = set()
        self.buys_waiting = False
        self.rebalance_due = False  # new targets not traded yet: waiting for live prices, or a refused order
        self.live_seen: set[str] = set()  # coins with a live bar since start: the market has a price for them
        self.problems: deque[str] = deque(maxlen=100)  # refused orders and failed steps, newest last
        # The model account's trades since start, for the live vs backtest check: orders filled, their value, the
        # fees, and what the fill prices cost against the price the order was sized at (the price at the decision).
        self.version = strategy_version(entry)
        self.trades = 0
        self.traded_usd = 0.0
        self.fees_usd = 0.0
        self.slippage_usd = 0.0
        self.order_refs: dict[Any, tuple[OrderSide, float]] = {}  # open orders: side and the price they were sized at
        self.counted: set[Any] = set()  # open orders already counted as a trade (an order may fill in parts)

    # ------------------------------------------------------------------------------------------- lifecycle

    def on_start(self) -> None:
        for coin in list(self.book.coins):
            if self.cache.instrument(instrument_id(coin)) is None:
                self.log.warning(f"Coinbase does not list {coin}-USD; {coin} is left out")
                self.book.drop(coin)
        if not self.book.coins:
            self.log.error("None of this strategy's coins is listed on Coinbase; nothing to do")
            return
        self.subscribe_bars([bar_type(c) for c in self.book.coins])
        now = self.clock.timestamp()
        self.started_at = datetime.fromtimestamp(now, UTC)
        first = closed_boundary(now) + STEP + GRACE_S
        self.clock.set_timer(
            "bar-close",
            timedelta(seconds=STEP),
            start_time=datetime.fromtimestamp(first, UTC),
            callback=self._on_timer,
            fire_immediately=True,
        )
        # Decide on the warm-up history at once, a moment after start (the model account is ready by then).
        self.clock.set_time_alert("warm-up", datetime.fromtimestamp(now + 1, UTC), callback=self._on_warm_up)
        if self.sink is not None:
            self.clock.set_timer(
                "desk",
                timedelta(seconds=DESK_EVERY_S),
                start_time=datetime.fromtimestamp(now + DESK_EVERY_S, UTC),
                callback=self._on_desk,
            )

    def on_bar(self, bar: Any) -> None:
        coin = str(bar.bar_type.instrument_id.symbol).split("-")[0]
        t = bar.ts_event // 1_000_000_000  # Coinbase stamps a candle with its start
        self.book.update(coin, Bar(t, _float(bar.open), _float(bar.high), _float(bar.low), _float(bar.close)))
        if coin not in self.live_seen:
            self.live_seen.add(coin)
            self._try_rebalance(force=False)  # trades that waited for a first live price

    def _on_warm_up(self, _event: Any) -> None:
        self._safe_step(None)

    def _on_timer(self, event: Any) -> None:
        self._safe_step(closed_boundary(event.ts_event / 1e9))  # the scheduled time: a late wake-up changes nothing

    def _on_desk(self, _event: Any) -> None:
        try:
            self.serve_customers()
        except Exception as exc:  # keep the node running; the next check tries again
            self.problems.append(f"desk failed: {exc!r}")
            self.log.error(f"Deciding for customers failed: {exc!r}")

    def _safe_step(self, boundary: int | None) -> None:
        try:
            self.step(boundary)
        except Exception as exc:  # keep the node running; the next bar tries again
            self.problems.append(f"step failed: {exc!r}")
            self.log.error(f"Step failed: {exc!r}")

    # ------------------------------------------------------------------------------------------- deciding

    def step(self, boundary: int | None) -> None:
        """Close bars before `boundary` (None: keep what is closed), decide on a newly closed bar, post status."""
        closed = boundary is not None and self.book.close(boundary)
        last = self.book.last_start()
        if closed and last is not None:
            bars = ", ".join(f"{c} {d[-1].close:g}" for c, d in self.book.closed.items() if d and d[-1].t == last)
            self.log.info(f"Bar {datetime.fromtimestamp(last, UTC):%H:%M}Z closed: {bars}")
        if self.model:
            if last is not None and last != self.decided_start:
                self.decided_start = last
                self._decide(datetime.fromtimestamp(last + STEP, UTC))
            self._try_rebalance(force=closed)
            self._post_status()
        self.serve_customers()

    def serve_customers(self) -> None:
        """Decide for every customer on their own settings who is due (desk.py) and hand the results to the outbox."""
        last = self.book.last_start()
        if self.sink is None or last is None:
            return
        seq, jobs = self.sink.work()
        if not jobs:
            return
        created = datetime.fromtimestamp(self.clock.timestamp(), UTC)
        decisions = self.desk.decide(self.book.history, last, seq, jobs, created)
        if decisions:
            self.log.info(f"Decided for {len(decisions)} customer subscription(s) on their own settings")
            self.sink.add_decisions(decisions)

    def _decide(self, now: datetime) -> None:
        decision = self.entry.decide(self.book.history(), self.settings, self.decide_state, now)
        if decision is None:
            return
        targets = {c: s for c, s in decision.targets.items() if c in self.book.coins}
        self.decisions.append((int(now.timestamp()), dict(decision.targets), decision.reason))
        self.log.info(f"Decision at {now:%Y-%m-%d %H:%M}Z: {decision.reason} -> {targets}")
        if self.sink is not None:
            prices = {c: p for c in targets if (p := self.book.last_price(c)) is not None}
            created = datetime.fromtimestamp(self.clock.timestamp(), UTC)
            signals = build_signals(self.slug, self.targets, targets, decision.reason, prices, created)
            self.sink.add_signals(signals)
        self.targets.update(targets)
        self.rebalance_due = True

    def _try_rebalance(self, force: bool) -> None:
        """Trade to the targets once every coin has a live price (or anyway, on a bar close)."""
        if self.rebalance_due and (force or self.live_seen.issuperset(self.book.coins)):
            self.rebalance_due = False
            self._rebalance()

    # ------------------------------------------------------------------------------------------- the model account

    def _holdings(self) -> tuple[float, dict[str, float], dict[str, float]]:
        account = self.portfolio.account(VENUE)
        free = account.balance_free(USD) if account else None
        cash = _float(free) if free is not None else 0.0
        held: dict[str, float] = {}
        prices: dict[str, float] = {}
        for coin in self.book.coins:
            price = self.book.last_price(coin)
            if price is not None:
                prices[coin] = price
            total = account.balance_total(Currency.from_str(coin)) if account else None
            if total is not None and _float(total) > 0:
                held[coin] = _float(total)
        return cash, held, prices

    def value_usd(self) -> float:
        cash, held, prices = self._holdings()
        return cash + sum(q * prices[c] for c, q in held.items() if c in prices)

    def _rebalance(self) -> None:
        self.pending_sells.clear()
        cash, held, prices = self._holdings()
        sells, buys = plan_orders(self.targets, held, cash, prices)
        for coin, qty in sells.items():
            order = self._market(coin, OrderSide.SELL, qty, prices[coin])
            if order is not None:
                self.pending_sells.add(order.client_order_id)
        self.buys_waiting = bool(buys)
        if not self.pending_sells:
            self._buy()

    def _buy(self) -> None:
        """Buy toward the targets from the cash there is now (after the sells), scaled down to fit."""
        self.buys_waiting = False
        cash, held, prices = self._holdings()
        _, buys = plan_orders(self.targets, held, cash, prices)
        total = sum(buys.values())
        if not total:
            return
        scale = min(1.0, cash * BUY_CASH_SHARE / (total * (1 + FEE_RATE)))
        for coin, usd in buys.items():
            self._market(coin, OrderSide.BUY, usd * scale / prices[coin], prices[coin])

    def _market(self, coin: str, side: OrderSide, qty: float, price: float) -> Any:
        instrument = self.cache.instrument(instrument_id(coin))
        if instrument is None:
            return None
        step = Decimal(str(instrument.size_increment))
        units = (Decimal(repr(qty)) / step).to_integral_value(rounding=ROUND_DOWN) * step
        minimum = Decimal(str(instrument.min_quantity or 0))
        if units <= 0 or units < minimum or float(units) * price < MIN_ORDER_USD:
            return None
        order = self.order_factory.market(
            instrument_id(coin), side, Quantity.from_str(f"{units:.{instrument.size_precision}f}")
        )
        self.order_refs[order.client_order_id] = (side, price)
        self.submit_order(order)
        return order

    def _order_done(self, client_order_id: Any) -> None:
        order = self.cache.order(client_order_id)
        if order is None or order.is_closed:
            self.order_refs.pop(client_order_id, None)
            self.counted.discard(client_order_id)
        if client_order_id in self.pending_sells and (order is None or order.is_closed):
            self.pending_sells.discard(client_order_id)
            if not self.pending_sells and self.buys_waiting:
                self._buy()

    def on_order_filled(self, event: Any) -> None:
        self._count_fill(event)
        self._order_done(event.client_order_id)

    def _count_fill(self, event: Any) -> None:
        ref = self.order_refs.get(event.client_order_id)
        if ref is None:
            return
        side, sized_at = ref
        qty, px = _float(event.last_qty), _float(event.last_px)
        if event.client_order_id not in self.counted:
            self.counted.add(event.client_order_id)
            self.trades += 1
        self.traded_usd += qty * px
        fee = event.commission
        if fee is not None:
            amount = _float(fee)
            self.fees_usd += amount if fee.currency == USD else amount * px  # a fee taken in the coin, at the fill
        worse = px - sized_at if side == OrderSide.BUY else sized_at - px
        self.slippage_usd += worse * qty

    def fill_stats(self) -> dict[str, Any]:
        """The trades since start, as sent with the model account's status."""
        return {"version": self.version, "trades": self.trades, "tradedUsd": round(self.traded_usd, 2),
                "feesUsd": round(self.fees_usd, 4), "slippageUsd": round(self.slippage_usd, 4)}

    def on_order_rejected(self, event: Any) -> None:
        self.problems.append(f"rejected: {event.reason}")
        self.log.warning(f"Model-account order rejected: {event.reason}")
        self.rebalance_due = True  # tried again at the next bar close
        self._order_done(event.client_order_id)

    def on_order_denied(self, event: Any) -> None:
        self.problems.append(f"denied: {event.reason}")
        self.log.warning(f"Model-account order denied: {event.reason}")
        self.rebalance_due = True
        self._order_done(event.client_order_id)

    def on_order_canceled(self, event: Any) -> None:
        self._order_done(event.client_order_id)

    def _post_status(self) -> None:
        value = self.value_usd()
        self.peak = max(self.peak, value)
        if self.peak > 0:
            self.max_drawdown_pct = max(self.max_drawdown_pct, (self.peak - value) / self.peak * 100)
        if self.sink is not None and self.started_at is not None:
            now = datetime.fromtimestamp(self.clock.timestamp(), UTC)
            body = status_body(self.started_at, self.start_usd, value, self.max_drawdown_pct, self.targets, now,
                               self.fill_stats())
            self.sink.set_status(body)
