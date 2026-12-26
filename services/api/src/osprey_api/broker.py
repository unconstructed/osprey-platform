"""The broker plug (docs/stocks-plan.md, section 3): what the API needs from any stock broker, and from the one stock
price feed. Each broker is one adapter behind it (alpaca.py today; SnapTrade later). Nothing else in the API knows
which broker it talks to. Paper accounts, plus the owner's one real-money account (realmoney.py; CLAUDE.md, rule 3).
"""

from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from typing import Literal, Protocol

Side = Literal["buy", "sell"]
MoveKind = Literal["deposit", "withdrawal", "buy", "sell", "dividend"]
# Where an order is. Final ones never change again.
FINAL = frozenset({"filled", "canceled", "expired", "rejected"})


class BrokerError(Exception):
    """The broker said no or couldn't be reached. `message` is safe to show the customer; it never holds a key."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status, self.message = status, message


@dataclass(frozen=True)
class BrokerAccount:
    cash: Decimal  # what a buy can use: cash only, never margin (stocks plan, decision 8)
    equity: Decimal  # cash plus the stocks' value


@dataclass(frozen=True)
class Position:
    symbol: str
    qty: Decimal
    market_value: Decimal
    avg_price: Decimal
    price: Decimal
    unrealized_pl: Decimal


@dataclass(frozen=True)
class Order:
    order_id: str  # ours (the broker's client order id), so a retry never trades twice
    symbol: str
    side: Side
    status: str  # new | accepted | partially_filled | filled | canceled | expired | rejected | ...
    notional: Decimal | None
    qty: Decimal | None
    filled_qty: Decimal
    filled_avg_price: Decimal | None
    limit_price: Decimal | None = None  # a limit order's price (Osprey's own orders are market orders: None)


@dataclass(frozen=True)
class Move:
    """One line of an account's history at the broker, whoever made it: money in or out, a trade or a dividend."""

    id: str
    day: date
    kind: MoveKind
    symbol: str | None
    qty: Decimal | None  # shares or coins, for a trade
    usd: Decimal | None  # its size in dollars, never negative; None when the broker doesn't say


@dataclass(frozen=True)
class Capabilities:
    fractional: bool = True
    dollar_orders: bool = True
    extended_hours: bool = False
    order_types: tuple[str, ...] = ("market",)


class Broker(Protocol):
    """One customer's (or Osprey's) account at a broker."""

    name: str  # shown to the customer, e.g. "Alpaca paper"
    capabilities: Capabilities

    def account(self) -> BrokerAccount: ...

    def positions(self) -> list[Position]: ...

    def place_order(self, order_id: str, symbol: str, side: Side, notional: Decimal | None = None,
                    qty: Decimal | None = None) -> Order:
        """A market order for the day, in dollars (`notional`) or shares (`qty`, to sell a whole holding). Placed while
        the market is closed, it waits for the open."""
        ...

    def order(self, order_id: str) -> Order | None: ...

    def open_buys(self) -> list[Order]:
        """The account's buy orders still open, whoever placed them (Osprey, or the customer at the broker)."""
        ...

    def history(self) -> list[Move]:
        """The latest deposits, withdrawals, trades and dividends (about 100), newest first."""
        ...


@dataclass(frozen=True)
class Asset:
    symbol: str
    name: str


@dataclass(frozen=True)
class StockQuote:
    price: Decimal
    prev_close: Decimal | None
    at: datetime


@dataclass(frozen=True, slots=True)
class DailyBar:
    """One closed session of a stock, adjusted for splits and dividends (for Test it first and the stock mixes'
    trend). `day` is the session's New York date."""

    day: date
    open: float
    high: float
    low: float
    close: float


@dataclass(frozen=True)
class MarketClock:
    is_open: bool
    next_open: datetime
    next_close: datetime


class Market(Protocol):
    """The one stock price feed for everyone (Osprey's own key), the market's hours and the stocks we offer."""

    def clock(self) -> MarketClock: ...

    def assets(self) -> list[Asset]:
        """US stocks and funds that are active, tradable and can be bought in fractions."""
        ...

    def quotes(self, symbols: list[str]) -> dict[str, StockQuote]: ...

    def bars(self, symbol: str, timeframe: str, start: datetime, end: datetime) -> list[tuple[int, float]]:
        """(unix seconds, close), oldest first. `timeframe` as Alpaca names it: 5Min, 1Hour, 1Day."""
        ...

    def daily(self, symbols: list[str], start: date, end: date) -> dict[str, list[DailyBar]]:
        """Daily bars from `start` to `end` (New York dates, both included), oldest first, adjusted for splits and
        dividends. A symbol with no bars is left out."""
        ...
