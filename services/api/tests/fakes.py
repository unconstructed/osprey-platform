"""FakeAlpaca: an in-memory paper account and price feed behind the broker plug (osprey_api/broker.py). No network."""

import random
from collections.abc import Callable
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from osprey_api.broker import (
    FINAL,
    Asset,
    BrokerAccount,
    BrokerError,
    Capabilities,
    DailyBar,
    MarketClock,
    Move,
    Order,
    Position,
    Side,
    StockQuote,
)

ASSETS = [Asset("AAPL", "Apple Inc. Common Stock"), Asset("SPY", "SPDR S&P 500 ETF Trust"),
          Asset("VOO", "Vanguard S&P 500 ETF"), Asset("MSFT", "Microsoft Corporation Common Stock"),
          Asset("AA", "Alcoa Corporation Common Stock"), Asset("TQQQ", "ProShares UltraPro QQQ"),
          Asset("VXUS", "Vanguard Total International Stock ETF"), Asset("BND", "Vanguard Total Bond Market ETF"),
          Asset("BIL", "SPDR Bloomberg 1-3 Month T-Bill ETF")]
NEW_YORK = ZoneInfo("America/New_York")
DAILY_FROM = date(2012, 1, 2)  # the first session of FakeAlpaca's daily bars


def synthetic_daily(symbol: str, end: date) -> list[DailyBar]:
    """Seeded daily bars for every weekday from DAILY_FROM to `end`: the same symbol always gives the same bars."""
    rng = random.Random(symbol)
    close, d, out = 100.0, DAILY_FROM, []
    while d <= end:
        if d.weekday() < 5:
            open_ = close * (1 + rng.gauss(0, 0.002))
            close = max(1.0, open_ * (1 + rng.gauss(0.0003, 0.01)))
            out.append(DailyBar(d, round(open_, 4), round(max(open_, close) * 1.003, 4),
                                round(min(open_, close) * 0.997, 4), round(close, 4)))
        d += timedelta(days=1)
    return out


def _weekday_at(day: datetime, at: time, after: datetime) -> datetime:
    """The first weekday from `day` on whose `at` (New York) is after `after`."""
    d = day.date()
    while True:
        t = datetime.combine(d, at, NEW_YORK)
        if d.weekday() < 5 and t > after:
            return t
        d += timedelta(days=1)


class FakeAlpaca:
    name = "Alpaca paper"
    real_money = False  # a live account (FakeOAuth.live_broker) is marked True, as alpaca.AlpacaLiveBroker
    capabilities = Capabilities()

    def __init__(self, cash: str = "100000") -> None:
        self.cash = Decimal(cash)
        self.held: dict[str, Decimal] = {}
        self.cost: dict[str, Decimal] = {}
        self.prices = {"AAPL": Decimal("200"), "SPY": Decimal("600"), "VOO": Decimal("550"),
                       "MSFT": Decimal("400"), "AA": Decimal("40"), "TQQQ": Decimal("80"), "VXUS": Decimal("70"),
                       "BND": Decimal("72"), "BIL": Decimal("92")}
        self.is_open = True
        # Set to the test clock's now (env.clock.now) for a market that keeps New York hours (9:30 to 4 pm on
        # weekdays) by that clock; None: a fixed clock that is open while is_open.
        self.now: Callable[[], datetime] | None = None
        self.auto_fill = True  # False: orders wait (accepted) until fill() or open_market()
        self.orders: dict[str, Order] = {}
        self.down = False  # every call fails, as when Alpaca can't be reached
        self.lose_answer = False  # place_order sends the order but the answer is lost
        self.error_after_accept: int | None = None  # place_order takes the order, then answers this HTTP error (5xx)
        self.refuse: str | None = None  # place_order is refused with this message
        self.placed: list[tuple[str, str, Side, Decimal | None, Decimal | None]] = []
        self.bar_points: list[tuple[int, float]] = []
        self.moves: list[Move] = []  # the account's history at the broker, newest first
        self.daily_since: dict[str, date] = {}  # a young holding: its daily bars start on this day
        self.daily_calls: list[tuple[tuple[str, ...], date, date]] = []  # (symbols, start, end) of each daily call
        self.holidays: set[date] = set()  # weekdays with no session: no daily bar

    def _up(self) -> None:
        if self.down:
            raise BrokerError(0, "Alpaca can't be reached right now. Try again in a minute.")

    # Market
    def clock(self) -> MarketClock:
        self._up()
        if self.now is None:
            t = datetime(2026, 12, 1, 14, 30, tzinfo=UTC)
            return MarketClock(self.is_open, t + timedelta(days=1), t + timedelta(hours=6, minutes=30))
        now = self.now()
        next_open = _weekday_at(now.astimezone(NEW_YORK), time(9, 30), now)
        next_close = _weekday_at(now.astimezone(NEW_YORK), time(16), now)
        return MarketClock(self.trading(), next_open.astimezone(UTC), next_close.astimezone(UTC))

    def trading(self) -> bool:
        """Open now: is_open, and with a clock, a weekday between 9:30 and 4 pm New York."""
        if not self.is_open or self.now is None:
            return self.is_open
        t = self.now().astimezone(NEW_YORK)
        return t.weekday() < 5 and time(9, 30) <= t.time() < time(16)

    def assets(self) -> list[Asset]:
        self._up()
        return list(ASSETS)

    def quotes(self, symbols: list[str]) -> dict[str, StockQuote]:
        self._up()
        at = datetime(2026, 11, 30, 12, 0, tzinfo=UTC)
        return {s: StockQuote(self.prices[s], self.prices[s] - 1, at) for s in symbols if s in self.prices}

    def bars(self, symbol: str, timeframe: str, start: datetime, end: datetime) -> list[tuple[int, float]]:
        self._up()
        return list(self.bar_points)

    def daily(self, symbols: list[str], start: date, end: date) -> dict[str, list[DailyBar]]:
        self._up()
        self.daily_calls.append((tuple(symbols), start, end))
        out = {}
        for s in symbols:
            if s in self.prices:
                first = max(start, self.daily_since.get(s, start))
                out[s] = [b for b in synthetic_daily(s, end) if b.day >= first and b.day not in self.holidays]
        return out

    # Broker
    def account(self) -> BrokerAccount:
        self._up()
        return BrokerAccount(self.cash, self.cash + sum(q * self.prices[s] for s, q in self.held.items()))

    def positions(self) -> list[Position]:
        self._up()
        return [Position(s, q, q * self.prices[s], self.cost[s] / q, self.prices[s],
                         q * self.prices[s] - self.cost[s]) for s, q in self.held.items() if q > 0]

    def place_order(self, order_id: str, symbol: str, side: Side, notional: Decimal | None = None,
                    qty: Decimal | None = None) -> Order:
        self._up()
        if self.refuse:
            raise BrokerError(403, f"Alpaca said no: {self.refuse}.")
        if order_id in self.orders:
            raise BrokerError(422, "Alpaca said no: client_order_id must be unique.")
        self.placed.append((order_id, symbol, side, notional, qty))
        self.orders[order_id] = Order(order_id, symbol, side, "accepted", notional, qty, Decimal(0), None)
        if self.trading() and self.auto_fill:
            self.fill(order_id)
        if self.lose_answer:
            raise BrokerError(0, "Alpaca can't be reached right now. Try again in a minute.")
        if self.error_after_accept is not None:
            raise BrokerError(self.error_after_accept, "Alpaca said no to that.")
        return self.orders[order_id]

    def order(self, order_id: str) -> Order | None:
        self._up()
        return self.orders.get(order_id)

    def open_buys(self) -> list[Order]:
        self._up()
        return [o for o in self.orders.values() if o.side == "buy" and o.status not in FINAL]

    def history(self) -> list[Move]:
        self._up()
        return list(self.moves)

    # Test helpers
    def fill(self, order_id: str, qty: Decimal | str | None = None, status: str = "filled") -> None:
        """Fills an order at the price now: in full, or `qty` shares of it (a part fill; status "canceled" for the
        rest cancelled at the close, "partially_filled" while it stays open)."""
        o = self.orders[order_id]
        price = self.prices[o.symbol]
        q = o.qty if o.qty is not None else ((o.notional or Decimal(0)) / price).quantize(Decimal("0.000000001"))
        if qty is not None:
            q = Decimal(str(qty))
        sign = 1 if o.side == "buy" else -1
        self.cash -= sign * q * price
        self.held[o.symbol] = self.held.get(o.symbol, Decimal(0)) + sign * q
        self.cost[o.symbol] = self.cost.get(o.symbol, Decimal(0)) + sign * q * price
        self.orders[order_id] = Order(o.order_id, o.symbol, o.side, status, o.notional, o.qty, q, price)

    def open_market(self) -> None:
        self.is_open = True
        self.fill_all()

    def fill_all(self) -> None:
        for oid, o in list(self.orders.items()):
            if o.status == "accepted":
                self.fill(oid)


class FakeOAuth:
    """Alpaca's sign-in: each code gives a token, and each token its own paper account, or with a live sign-in its own
    live account (a FakeAlpaca marked real_money, with $1,000 of cash). A paper token can't read a live account: a
    code starting "paper" signed in as live fails there, as Alpaca's live address refuses a paper token."""

    def __init__(self) -> None:
        self.accounts: dict[str, FakeAlpaca] = {}
        self.live_accounts: dict[str, FakeAlpaca] = {}

    def authorize_url(self, state: str, live: bool = False) -> str:
        return f"https://app.alpaca.markets/oauth/authorize?env={'live' if live else 'paper'}&state={state}"

    def exchange(self, code: str) -> str:
        if code == "bad":
            raise BrokerError(401, "Alpaca said no: invalid code.")
        return f"token-{code}"

    def broker(self, token: str) -> FakeAlpaca:
        return self.accounts.setdefault(token, FakeAlpaca(cash="5000"))

    def live_broker(self, token: str) -> FakeAlpaca:
        if token.startswith("token-paper"):
            raise BrokerError(401, "Alpaca said no: this sign-in can't reach a live account.")
        if token not in self.live_accounts:
            live = FakeAlpaca(cash="1000")
            live.name, live.real_money = "Alpaca", True
            self.live_accounts[token] = live
        return self.live_accounts[token]
