"""FakeAlpaca: an in-memory paper account and price feed behind the broker plug (osprey_api/broker.py). No network."""

from datetime import UTC, datetime, timedelta
from decimal import Decimal

from osprey_api.broker import (
    Asset,
    BrokerAccount,
    BrokerError,
    Capabilities,
    MarketClock,
    Order,
    Position,
    Side,
    StockQuote,
)

ASSETS = [Asset("AAPL", "Apple Inc. Common Stock"), Asset("SPY", "SPDR S&P 500 ETF Trust"),
          Asset("VOO", "Vanguard S&P 500 ETF"), Asset("MSFT", "Microsoft Corporation Common Stock"),
          Asset("AA", "Alcoa Corporation Common Stock"), Asset("TQQQ", "ProShares UltraPro QQQ")]


class FakeAlpaca:
    name = "Alpaca paper"
    capabilities = Capabilities()

    def __init__(self, cash: str = "100000") -> None:
        self.cash = Decimal(cash)
        self.held: dict[str, Decimal] = {}
        self.cost: dict[str, Decimal] = {}
        self.prices = {"AAPL": Decimal("200"), "SPY": Decimal("600"), "VOO": Decimal("550"),
                       "MSFT": Decimal("400"), "AA": Decimal("40"), "TQQQ": Decimal("80")}
        self.is_open = True
        self.orders: dict[str, Order] = {}
        self.down = False  # every call fails, as when Alpaca can't be reached
        self.lose_answer = False  # place_order sends the order but the answer is lost
        self.refuse: str | None = None  # place_order is refused with this message
        self.placed: list[tuple[str, str, Side, Decimal | None, Decimal | None]] = []
        self.bar_points: list[tuple[int, float]] = []

    def _up(self) -> None:
        if self.down:
            raise BrokerError(0, "Alpaca can't be reached right now. Try again in a minute.")

    # Market
    def clock(self) -> MarketClock:
        self._up()
        t = datetime(2026, 12, 1, 14, 30, tzinfo=UTC)
        return MarketClock(self.is_open, t + timedelta(days=1), t + timedelta(hours=6, minutes=30))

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
        if self.is_open:
            self.fill(order_id)
        if self.lose_answer:
            raise BrokerError(0, "Alpaca can't be reached right now. Try again in a minute.")
        return self.orders[order_id]

    def order(self, order_id: str) -> Order | None:
        self._up()
        return self.orders.get(order_id)

    # Test helpers
    def fill(self, order_id: str) -> None:
        o = self.orders[order_id]
        price = self.prices[o.symbol]
        q = o.qty if o.qty is not None else ((o.notional or Decimal(0)) / price).quantize(Decimal("0.000000001"))
        sign = 1 if o.side == "buy" else -1
        self.cash -= sign * q * price
        self.held[o.symbol] = self.held.get(o.symbol, Decimal(0)) + sign * q
        self.cost[o.symbol] = self.cost.get(o.symbol, Decimal(0)) + sign * q * price
        self.orders[order_id] = Order(o.order_id, o.symbol, o.side, "filled", o.notional, o.qty, q, price)

    def open_market(self) -> None:
        self.is_open = True
        for oid, o in list(self.orders.items()):
            if o.status == "accepted":
                self.fill(oid)


class FakeOAuth:
    """Alpaca's sign-in: each code gives a token, and each token its own paper account."""

    def __init__(self) -> None:
        self.accounts: dict[str, FakeAlpaca] = {}

    def authorize_url(self, state: str) -> str:
        return f"https://app.alpaca.markets/oauth/authorize?env=paper&state={state}"

    def exchange(self, code: str) -> str:
        if code == "bad":
            raise BrokerError(401, "Alpaca said no: invalid code.")
        return f"token-{code}"

    def broker(self, token: str) -> FakeAlpaca:
        return self.accounts.setdefault(token, FakeAlpaca(cash="5000"))
