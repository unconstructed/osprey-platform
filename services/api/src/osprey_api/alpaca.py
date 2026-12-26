"""The Alpaca adapter behind the broker plug (broker.py): the paper trading API and Alpaca's free market data (IEX).

Paper by default: AlpacaBroker (Osprey's shared Demo account and every customer's own connected account) is fixed to
paper-api.alpaca.markets and refuses any other trading address, so none of its orders can reach a real-money account
(CLAUDE.md, rule 3). The one exception is AlpacaLiveBroker, a separate class for real-money accounts (realmoney.py):
the owner's, made only from the owner's live key (ALPACA_LIVE_KEY_ID; owner, 2026-12-16), and an invited customer's
own, made only from their own live sign-in's token (owner, 2026-12-20). It is the only thing that uses the live trading
address api.alpaca.markets, and is reached only for stock account owner "real" and that one user. Market data stays
on Osprey's paper key (AlpacaMarket). Keys and tokens come from the environment (config.py) or a sign-in, and travel
only in request headers; they are never logged or put in an error message. Tests use a fake (tests/fakes.py) or an
httpx mock transport; no network.
"""

import logging
from dataclasses import replace
from datetime import UTC, date, datetime, time
from decimal import Decimal
from typing import Any
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

import httpx

from .broker import (
    Asset,
    BrokerAccount,
    BrokerError,
    Capabilities,
    DailyBar,
    MarketClock,
    Move,
    MoveKind,
    Order,
    Position,
    Side,
    StockQuote,
)

log = logging.getLogger(__name__)

PAPER_URL = "https://paper-api.alpaca.markets"
LIVE_URL = "https://api.alpaca.markets"  # real money: AlpacaLiveBroker only
DATA_URL = "https://data.alpaca.markets"
FEED = "iex"  # the free feed: live prices and charts
# Past daily bars ask the whole market's feed (SIP) first: free for bars more than 15 minutes old, from 2016. The IEX
# feed's daily bars only start in mid-2020 (seen on the dev box, 2026-12-15), which cut Test it first to about 5
# years. If Alpaca refuses SIP for this key, IEX is asked instead.
HISTORY_FEED = "sip"
# Alpaca's sign-in for outside apps (OAuth, "Alpaca Connect"). The token is asked of api.alpaca.markets (the only host
# with /oauth/token); env=paper makes the customer pick a paper account, and its orders go only to PAPER_URL. An
# invited customer's real-money sign-in asks env=live, and its orders go only to LIVE_URL (AlpacaOAuth.live_broker).
AUTHORIZE_URL = "https://app.alpaca.markets/oauth/authorize"
TOKEN_URL = "https://api.alpaca.markets/oauth/token"
SCOPE = "account:write trading"
TIMEOUT = 10
NEW_YORK = ZoneInfo("America/New_York")
# Daily bars: symbols per request, bars per page (Alpaca's most), and a stop for a page token that never ends.
DAILY_BATCH, DAILY_PAGE, DAILY_MAX_PAGES = 40, 10_000, 50


def key_headers(key_id: str, secret: str) -> dict[str, str]:
    """Osprey's own key (the shared Demo account and the price feed)."""
    return {"APCA-API-KEY-ID": key_id, "APCA-API-SECRET-KEY": secret}


def token_headers(token: str) -> dict[str, str]:
    """A customer's own paper account, connected with Alpaca's sign-in (OAuth)."""
    return {"Authorization": f"Bearer {token}"}


def _call(client: httpx.Client, method: str, path: str, **kw: Any) -> Any:
    try:
        r = client.request(method, path, **kw)
    except httpx.HTTPError as e:
        log.warning("alpaca %s %s: %s", method, path, type(e).__name__)
        raise BrokerError(0, "Alpaca can't be reached right now. Try again in a minute.") from None
    if r.status_code == 404:
        return None
    if r.status_code >= 400:
        try:
            said = str(r.json().get("message") or "")
        except ValueError:
            said = ""
        log.warning("alpaca %s %s: %s %s", method, path, r.status_code, said[:200])
        if r.status_code in (401, 403) and not said:
            raise BrokerError(r.status_code, "Alpaca didn't accept Osprey's sign-in for this account.")
        raise BrokerError(r.status_code, f"Alpaca said no: {said}." if said else "Alpaca said no to that.")
    return r.json()


def _d(v: Any) -> Decimal | None:
    return None if v in (None, "") else Decimal(str(v))


def _t(v: str) -> datetime:
    return datetime.fromisoformat(v.replace("Z", "+00:00"))


class _AlpacaAccount:
    """One Alpaca account's cash, holdings and orders, at the trading address its class fixes (`url`). A client for
    any other address is refused, so a paper account's broker can never be pointed at the live address."""

    name = ""
    url = ""
    capabilities = Capabilities()

    def __init__(self, headers: dict[str, str], client: httpx.Client | None = None) -> None:
        self.client = client or httpx.Client(base_url=self.url, timeout=TIMEOUT, headers=headers)
        if self.client.base_url.host != httpx.URL(self.url).host:
            raise ValueError(f"{type(self).__name__} trades only at {self.url}")

    def account(self) -> BrokerAccount:
        a = _call(self.client, "GET", "/v2/account") or {}
        return BrokerAccount(cash=_d(a.get("cash")) or Decimal(0), equity=_d(a.get("equity")) or Decimal(0))

    def positions(self) -> list[Position]:
        return [Position(symbol=p["symbol"], qty=_d(p["qty"]) or Decimal(0),
                         market_value=_d(p.get("market_value")) or Decimal(0),
                         avg_price=_d(p.get("avg_entry_price")) or Decimal(0),
                         price=_d(p.get("current_price")) or Decimal(0),
                         unrealized_pl=_d(p.get("unrealized_pl")) or Decimal(0))
                for p in _call(self.client, "GET", "/v2/positions") or []]

    def place_order(self, order_id: str, symbol: str, side: Side, notional: Decimal | None = None,
                    qty: Decimal | None = None) -> Order:
        if (notional is None) == (qty is None):
            raise ValueError("give notional or qty")
        body: dict[str, str] = {"symbol": symbol, "side": side, "type": "market", "time_in_force": "day",
                                "client_order_id": order_id}
        if notional is not None:
            body["notional"] = f"{notional:.2f}"
        else:
            body["qty"] = str(qty)
        return _order(_call(self.client, "POST", "/v2/orders", json=body))

    def order(self, order_id: str) -> Order | None:
        o = _call(self.client, "GET", "/v2/orders:by_client_order_id", params={"client_order_id": order_id})
        return _order(o) if o else None

    def open_buys(self) -> list[Order]:
        rows = _call(self.client, "GET", "/v2/orders", params={"status": "open", "side": "buy", "limit": 500}) or []
        return [_order(o) for o in rows if o.get("side") == "buy"]

    def history(self) -> list[Move]:
        return _moves(_call(self.client, "GET", "/v2/account/activities",
                            params={"activity_types": "FILL,CSD,CSW,JNLC,DIV", "page_size": 100}) or [])


class AlpacaBroker(_AlpacaAccount):
    """One Alpaca paper account (pretend money): always paper-api.alpaca.markets."""

    name = "Alpaca paper"
    url = PAPER_URL


class AlpacaLiveBroker(_AlpacaAccount):
    """A real-money Alpaca account (realmoney.py): api.alpaca.markets. The owner's is made only in main.create_app
    from ALPACA_LIVE_KEY_ID and ALPACA_LIVE_SECRET_KEY; an invited customer's only from their own live sign-in's token
    (AlpacaOAuth.live_broker). Each only ever gets its own user's orders (realmoney.check_send)."""

    name = "Alpaca"
    url = LIVE_URL
    real_money = True  # realmoney.is_live: a paper account's order is never sent here


def _order(o: dict[str, Any]) -> Order:
    return Order(order_id=o["client_order_id"], symbol=o["symbol"], side=o["side"], status=o["status"],
                 notional=_d(o.get("notional")), qty=_d(o.get("qty")), filled_qty=_d(o.get("filled_qty")) or Decimal(0),
                 filled_avg_price=_d(o.get("filled_avg_price")), limit_price=_d(o.get("limit_price")))


def _moves(rows: list[dict[str, Any]]) -> list[Move]:
    """Alpaca's activities as history, newest first. An order that filled in parts is one line; cash moved to or from
    the account by Alpaca itself (JNLC, such as a paper account's first money) counts as in or out."""
    out: dict[str, Move] = {}
    for a in rows:
        if a["activity_type"] == "FILL":
            qty, price = _d(a.get("qty")) or Decimal(0), _d(a.get("price")) or Decimal(0)
            key, usd = str(a.get("order_id") or a["id"]), qty * price
            before = out.get(key)
            if before is not None:
                out[key] = replace(before, qty=(before.qty or 0) + qty, usd=(before.usd or 0) + usd)
                continue
            side: Side = "buy" if a.get("side") == "buy" else "sell"
            out[key] = Move(key, _t(a["transaction_time"]).astimezone(NEW_YORK).date(), side, a.get("symbol"), qty, usd)
        elif moved := _d(a.get("net_amount")):
            kind: MoveKind = "dividend" if a["activity_type"] == "DIV" else "deposit" if moved > 0 else "withdrawal"
            out[a["id"]] = Move(a["id"], date.fromisoformat(a["date"]), kind, a.get("symbol") or None, None, abs(moved))
    return sorted(out.values(), key=lambda m: m.day, reverse=True)


class AlpacaMarket:
    """Prices (IEX, free), market hours and the list of stocks, all with Osprey's own key."""

    def __init__(self, headers: dict[str, str], trading: httpx.Client | None = None,
                 data: httpx.Client | None = None) -> None:
        self.trading = trading or httpx.Client(base_url=PAPER_URL, timeout=TIMEOUT, headers=headers)
        self.data = data or httpx.Client(base_url=DATA_URL, timeout=TIMEOUT, headers=headers)

    def clock(self) -> MarketClock:
        c = _call(self.trading, "GET", "/v2/clock") or {}
        return MarketClock(is_open=bool(c["is_open"]), next_open=_t(c["next_open"]), next_close=_t(c["next_close"]))

    def assets(self) -> list[Asset]:
        rows = _call(self.trading, "GET", "/v2/assets", params={"status": "active", "asset_class": "us_equity"}) or []
        return [Asset(a["symbol"], a.get("name") or a["symbol"]) for a in rows
                if a.get("tradable") and a.get("fractionable")]

    def quotes(self, symbols: list[str]) -> dict[str, StockQuote]:
        if not symbols:
            return {}
        snaps = _call(self.data, "GET", "/v2/stocks/snapshots", params={"symbols": ",".join(symbols), "feed": FEED})
        out: dict[str, StockQuote] = {}
        for sym, s in (snaps or {}).items():
            trade = (s or {}).get("latestTrade") or {}
            if trade.get("p") is None:
                continue
            prev = ((s or {}).get("prevDailyBar") or {}).get("c")
            out[sym] = StockQuote(price=Decimal(str(trade["p"])), prev_close=_d(prev), at=_t(trade["t"]))
        return out

    def bars(self, symbol: str, timeframe: str, start: datetime, end: datetime) -> list[tuple[int, float]]:
        got = _call(self.data, "GET", f"/v2/stocks/{symbol}/bars", params={
            "timeframe": timeframe, "start": start.isoformat(), "end": end.isoformat(), "feed": FEED,
            "limit": 10000, "adjustment": "split"}) or {}
        return [(int(_t(b["t"]).timestamp()), float(b["c"])) for b in got.get("bars") or []]

    def daily(self, symbols: list[str], start: date, end: date) -> dict[str, list[DailyBar]]:
        """Adjusted daily bars (adjustment=all: splits and dividends), 40 symbols a request, every page. A bar's
        time is read as its New York date. Asks the SIP feed (from 2016) and, if Alpaca refuses it, the IEX feed."""
        try:
            return self._daily(symbols, start, end, HISTORY_FEED)
        except BrokerError as e:
            if e.status not in (403, 422):
                raise
            log.warning("alpaca daily bars: the %s feed was refused (%s); asking %s", HISTORY_FEED, e.status, FEED)
            return self._daily(symbols, start, end, FEED)

    def _daily(self, symbols: list[str], start: date, end: date, feed: str) -> dict[str, list[DailyBar]]:
        first = datetime.combine(start, time(0), NEW_YORK).astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        # A day's bar is stamped at its start. Ending the ask at 8 pm (after-hours trading ends) keeps it hours old
        # just after midnight, when the first fetch of a day comes: SIP refuses anything under 15 minutes old.
        last = datetime.combine(end, time(20, 0), NEW_YORK).astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        out: dict[str, dict[date, DailyBar]] = {}
        for i in range(0, len(symbols), DAILY_BATCH):
            params: dict[str, str | int] = {
                "symbols": ",".join(symbols[i:i + DAILY_BATCH]), "timeframe": "1Day", "start": first, "end": last,
                "adjustment": "all", "feed": feed, "limit": DAILY_PAGE}
            for _ in range(DAILY_MAX_PAGES):
                got = _call(self.data, "GET", "/v2/stocks/bars", params=params) or {}
                for sym, rows in (got.get("bars") or {}).items():
                    days = out.setdefault(sym, {})
                    for b in rows or []:
                        day = _t(b["t"]).astimezone(NEW_YORK).date()
                        days[day] = DailyBar(day, float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]))
                token = got.get("next_page_token")
                if not token:
                    break
                params = params | {"page_token": str(token)}
            else:
                log.warning("alpaca daily bars: more than %s pages", DAILY_MAX_PAGES)
                raise BrokerError(0, "Alpaca's daily prices didn't all come through. Try again in a minute.")
        return {sym: [days[d] for d in sorted(days)] for sym, days in out.items() if days}


class AlpacaOAuth:
    """Connecting a customer's own paper account, or an invited customer's live one. The client secret and the tokens
    stay on the server."""

    def __init__(self, client_id: str, client_secret: str, redirect_uri: str,
                 client: httpx.Client | None = None) -> None:
        self.client_id, self._secret, self.redirect_uri = client_id, client_secret, redirect_uri
        self.client = client or httpx.Client(timeout=TIMEOUT)

    def authorize_url(self, state: str, live: bool = False) -> str:
        """Alpaca's sign-in page: a paper account, or with `live` (an invited customer's real-money account,
        realmoney.py) a live one."""
        return AUTHORIZE_URL + "?" + urlencode({"response_type": "code", "client_id": self.client_id,
                                               "redirect_uri": self.redirect_uri, "state": state, "scope": SCOPE,
                                               "env": "live" if live else "paper"})

    def exchange(self, code: str) -> str:
        """The access token for a sign-in's code. Raises BrokerError (the code and secret are never in it)."""
        got = _call(self.client, "POST", TOKEN_URL, data={
            "grant_type": "authorization_code", "code": code, "client_id": self.client_id,
            "client_secret": self._secret, "redirect_uri": self.redirect_uri})
        token = (got or {}).get("access_token")
        if not token:
            raise BrokerError(400, "Alpaca didn't finish the sign-in. Try connecting again.")
        return str(token)

    def broker(self, token: str) -> AlpacaBroker:
        return AlpacaBroker(token_headers(token))

    def live_broker(self, token: str) -> AlpacaLiveBroker:
        """A live sign-in's account: api.alpaca.markets, with that customer's own token (never the owner's key). A
        paper token can't read it, so connections.finish refuses a paper account signed in as live."""
        return AlpacaLiveBroker(token_headers(token))
