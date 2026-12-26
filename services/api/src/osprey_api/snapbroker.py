"""Stock orders in a customer's own broker account, connected through SnapTrade: the broker plug (broker.py) over
snaptrade.py. It is real money: every order reaches it through stocks.send, with real money's switch and caps
(realmoney.py), as in a live Alpaca account. Which account it is: brokerlinks.stock_broker.

SnapTrade doesn't look an order up by our id, so snaptrade_orders keeps the broker's id beside ours. It is written
before the order goes out: when the answer is lost, the order is found again in the account's list, never sent again.
"""

from datetime import datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import select

from .broker import FINAL, BrokerAccount, BrokerError, Capabilities, Move, MoveKind, Order, Position, Side
from .clock import get_clock
from .db import session_scope
from .models import SnapTradeOrder, StockOrder
from .snaptrade import SnapTrade, SnapUser

NEW_YORK = ZoneInfo("America/New_York")
STOCKS = {"stock", "adr", "cef", "etf", "mutualfund", "preferred_stock"}
# SnapTrade's words for where an order is -> ours. Anything else is still open.
STATUS = {"EXECUTED": "filled", "PARTIAL": "partially_filled", "PARTIALLY_EXECUTED": "partially_filled",
          "REJECTED": "rejected", "FAILED": "rejected", "CANCELED": "canceled", "PARTIAL_CANCELED": "canceled",
          "REPLACED": "canceled", "EXPIRED": "expired"}
# SnapTrade's words for what happened in an account -> ours. The rest (fees, interest, options) isn't shown.
MOVES: dict[str, MoveKind] = {"CONTRIBUTION": "deposit", "WITHDRAWAL": "withdrawal", "BUY": "buy", "SELL": "sell",
                              "DIVIDEND": "dividend"}
CLOCKS_APART = timedelta(minutes=1)  # the broker's clock and ours
PRICE_MOVES = Decimal("0.05")  # how far a dollar order's worth may be from what we asked for, to still be ours


def dec(value: Any) -> Decimal | None:
    try:
        d = Decimal(str(value))
    except InvalidOperation:
        return None
    return d if d.is_finite() else None


def _time(value: Any) -> datetime | None:
    try:
        t = datetime.fromisoformat(str(value))
    except ValueError:
        return None
    return t if t.tzinfo else None


def _leg(o: dict[str, Any]) -> tuple[str, str] | None:
    """(symbol, side) of an order for one stock, or None for anything else."""
    legs = o.get("legs") or []
    what = (legs[0].get("instrument") or {}) if len(legs) == 1 else {}
    if what.get("kind") not in STOCKS or legs[0].get("action") not in ("BUY", "SELL"):
        return None
    return str(what.get("raw_symbol") or what.get("symbol") or ""), legs[0]["action"].lower()


def history(snap: SnapTrade, user: SnapUser, account_id: str) -> list[Move]:
    """An account's latest deposits, withdrawals, trades and dividends, newest first."""
    out = list[Move]()
    for t in snap.transactions(user, account_id, ",".join(MOVES), 100):
        kind, at, what = MOVES.get(str(t.get("type"))), _time(t.get("date")), t.get("instrument") or {}
        if kind is None or at is None or what.get("kind") == "option":  # BUY and SELL bring the option trades along
            continue
        usd, qty = dec(t.get("amount")), dec(t.get("units"))
        if (t.get("priced_in") or {}).get("code") not in ("USD", "USDC"):  # another currency, or not known (null)
            usd = None
        out.append(Move(str(t.get("transaction_id")), at.astimezone(NEW_YORK).date(), kind,
                        str(what.get("raw_symbol") or what.get("symbol") or "") or None,
                        abs(qty) if qty else None, None if usd is None else abs(usd)))
    return out


class SnapBroker:
    capabilities = Capabilities()
    real_money = True  # realmoney.is_live

    def __init__(self, snap: SnapTrade, user: SnapUser, account_id: str, name: str) -> None:
        self._snap, self._user, self._account, self.name = snap, user, account_id, name

    # --- reading ---

    def _holdings(self) -> tuple[list[Position], Decimal, datetime | None]:
        """The stocks, the USDC (some brokers list it as a holding), and when SnapTrade read them."""
        got = self._snap.positions_page(self._user, self._account)
        out, usdc = list[Position](), Decimal(0)
        for p in got.get("results") or []:
            what, qty = p.get("instrument") or {}, dec(p.get("units"))
            if str(what.get("raw_symbol")) == "USDC" and qty:
                usdc += qty
            if what.get("kind") not in STOCKS or not qty or p.get("cash_equivalent") or (
                    p.get("currency") or "USD") != "USD":
                continue
            symbol, price = str(what.get("raw_symbol") or what.get("symbol") or ""), dec(p.get("price"))
            if price is None:  # its worth counts toward the caps, so it is never guessed
                price = self._price(symbol)
            avg = dec(p.get("cost_basis")) or price
            out.append(Position(symbol=symbol, qty=qty, market_value=qty * price, avg_price=avg, price=price,
                                unrealized_pl=qty * (price - avg)))
        return out, usdc, _time((got.get("data_freshness") or {}).get("as_of"))

    def _price(self, symbol: str) -> Decimal:
        from .stocks import get_stocks

        q = get_stocks().quotes([symbol], get_clock().now()).get(symbol)
        if q is None:
            raise BrokerError(0, f"There's no price for your {symbol} right now. Try again in a minute.")
        return q.price

    def positions(self) -> list[Position]:
        return self._holdings()[0]

    def account(self) -> BrokerAccount:
        """Cash is dollars and USDC, never borrowed money. SnapTrade's copy can be a little old: what Osprey bought
        since then is taken off, so the same dollars aren't spent twice."""
        b = self._snap.balances(self._user, self._account)
        listed = {c.get("currency"): dec(c.get("amount")) or Decimal(0) for c in b.get("cash") or []}
        positions, usdc, _ = self._holdings()
        cash = listed.get("USD", Decimal(0)) + max(usdc, listed.get("USDC", Decimal(0)))
        held = sum((p.market_value for p in positions), Decimal(0))
        return BrokerAccount(cash=cash - self._spent_since(_time((b.get("data_freshness") or {}).get("as_of"))),
                             equity=cash + held)

    def _spent_since(self, as_of: datetime | None) -> Decimal:
        if as_of is None:
            return Decimal(0)
        with session_scope() as s:
            rows = s.execute(select(StockOrder.filled_qty, StockOrder.filled_price).join(
                SnapTradeOrder, SnapTradeOrder.order_id == StockOrder.id).where(
                SnapTradeOrder.account_id == self._account, StockOrder.side == "buy",
                StockOrder.updated_at > as_of, StockOrder.status.in_(tuple(FINAL)))).all()
        return sum((q * p for q, p in rows if q and p), Decimal(0))

    def history(self) -> list[Move]:
        return history(self._snap, self._user, self._account)

    # --- orders ---

    def place_order(self, order_id: str, symbol: str, side: Side, notional: Decimal | None = None,
                    qty: Decimal | None = None) -> Order:
        if (notional is None) == (qty is None):
            raise ValueError("give notional or qty")
        with session_scope() as s:
            s.add(SnapTradeOrder(order_id=order_id, account_id=self._account, brokerage_order_id=None, symbol=symbol,
                                 side=side, notional=notional, qty=qty, sent_at=get_clock().now()))
        size: dict[str, Any] = {"notional_value": f"{notional:.2f}"} if qty is None else {"units": float(qty)}
        try:
            got = self._snap.place(self._user, {
                "account_id": self._account, "action": side.upper(), "symbol": symbol, "order_type": "Market",
                "time_in_force": "Day", "trading_session": "REGULAR", **size}) or {}
        except BrokerError as e:
            if 400 <= e.status < 500 and e.status != 408:
                raise BrokerError(e.status, f"{self.name} didn't take this order. {e.message}") from None
            raise BrokerError(0, e.message) from None  # it may have gone through
        if got.get("brokerage_order_id"):
            self._keep(order_id, str(got["brokerage_order_id"]))
        return self._order(order_id, symbol, side, notional, qty, got)

    @staticmethod
    def _keep(order_id: str, brokerage_order_id: str) -> None:
        with session_scope() as s:
            s.get_one(SnapTradeOrder, order_id).brokerage_order_id = brokerage_order_id

    @staticmethod
    def _order(order_id: str, symbol: str, side: Side, notional: Decimal | None, qty: Decimal | None,
               o: dict[str, Any]) -> Order:
        status = STATUS.get(str(o.get("status")), "accepted")
        filled, price = dec(o.get("filled_quantity")) or Decimal(0), dec(o.get("execution_price"))
        if (status == "filled" or filled or o.get("status") == "PARTIAL_CANCELED") and not (filled and price):
            status = "accepted"  # how much, at what price, isn't in yet: it is asked again
        return Order(order_id=order_id, symbol=symbol, side=side, status=status, notional=notional, qty=qty,
                     filled_qty=filled, filled_avg_price=price,
                     limit_price=dec((o.get("order_type") or {}).get("limit_price"))
                     if isinstance(o.get("order_type"), dict) else None)

    def order(self, order_id: str) -> Order | None:
        with session_scope() as s:
            row = s.get(SnapTradeOrder, order_id)
            if row is None or row.account_id != self._account:
                return None
            s.expunge(row)
        side: Side = "buy" if row.side == "buy" else "sell"
        if row.brokerage_order_id is None:
            got = self._find(row)
            if got is None:
                return None
            self._keep(order_id, str(got["brokerage_order_id"]))
        else:
            try:
                got = self._snap.order(self._user, self._account, row.brokerage_order_id)
            except BrokerError as e:
                if e.status == 404:
                    return None
                raise
        return self._order(order_id, row.symbol, side, row.notional, row.qty, got)

    def _find(self, row: SnapTradeOrder) -> dict[str, Any] | None:
        """The order whose answer was lost, in the account's list: the same stock, side and size, sent then and not
        another order of ours. None: it never got there. Two that fit: we can't tell, so it stays unknown."""
        with session_scope() as s:
            ours = set(s.scalars(select(SnapTradeOrder.brokerage_order_id).where(
                SnapTradeOrder.account_id == self._account)))
        fits = []
        for o in self._orders():
            at = _time(o.get("time_placed"))
            if (o.get("brokerage_order_id") in ours or _leg(o) != (row.symbol, row.side)
                    or (at is not None and abs(at - row.sent_at) > CLOCKS_APART)
                    or not self._same_size(row, o)):
                continue
            fits.append(o)
        if len(fits) > 1:
            raise BrokerError(0, f"{self.name} has more than one order that could be this one.")
        return fits[0] if fits else None

    def _same_size(self, row: SnapTradeOrder, o: dict[str, Any]) -> bool:
        """The shares we asked for, or shares worth the dollars we asked for. Raises when its size can't be told."""
        total = dec(o.get("total_quantity"))
        if total is None:
            raise BrokerError(0, f"{self.name} doesn't say how big an order that could be this one is.")
        if row.notional is None:
            return total == row.qty
        worth = total * (dec(o.get("execution_price")) or self._price(row.symbol))
        return abs(worth - row.notional) <= row.notional * PRICE_MOVES

    def _orders(self) -> list[dict[str, Any]]:
        """The account's orders of the last 30 days, whoever placed them: the last day's are live."""
        old, new = (self._snap.orders(self._user, self._account, which) for which in ("all", "recent"))
        return list({str(o.get("brokerage_order_id")): o for o in [*old, *new]}.values())

    def open_buys(self) -> list[Order]:
        """Also the buys that filled after SnapTrade last read the holdings: they aren't in positions() yet, and a cap
        must never miss one (it may count one twice)."""
        orders = self._orders()
        as_of = self._holdings()[2]
        with session_scope() as s:
            ours = {r.brokerage_order_id: (r.order_id, r.notional) for r in s.scalars(select(SnapTradeOrder).where(
                SnapTradeOrder.account_id == self._account, SnapTradeOrder.brokerage_order_id.is_not(None)))}
        out: list[Order] = []
        for o in orders:
            leg = _leg(o)
            if leg is None or leg[1] != "buy":
                continue
            theirs = str(o.get("brokerage_order_id"))
            order_id, notional = ours.get(theirs, (theirs, None))
            total, filled = dec(o.get("total_quantity")), dec(o.get("filled_quantity")) or Decimal(0)
            price = dec(o.get("execution_price"))
            qty = None if notional is not None else total
            at = _time(o.get("time_executed")) or _time(o.get("time_updated")) or _time(o.get("time_placed"))
            if filled and as_of is not None and at is not None and at > as_of:
                out.append(Order(order_id + ":filled", leg[0], "buy", "filled", None, filled, Decimal(0), None, price))
            open_buy = self._order(order_id, leg[0], "buy", notional, qty, o)
            if open_buy.status in FINAL:  # an executed one stays open until it says how much it filled
                continue
            if notional is None and qty is None:
                raise BrokerError(0, "One of your open orders can't be read right now. Try again in a minute.")
            out.append(open_buy)
        return out
