"""Connect your own broker through SnapTrade (brokerlinks.py), and your own Alpaca accounts (connections.py): status,
start, Alpaca's return, disconnect. Alpaca paper for anyone's paper account (pretend.py); live (real money) for invited
customers only."""

import html
import logging
from typing import Any

from fastapi import APIRouter
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, Field

from .. import brokerlinks, connections
from ..auth import CurrentUser, Db
from ..broker import BrokerError
from ..clock import get_clock
from ..errors import ApiError

log = logging.getLogger(__name__)
router = APIRouter()


@router.get("/brokers/alpaca")
def status(db: Db, user: CurrentUser) -> dict[str, Any]:
    return connections.status(db, user.key)


@router.post("/brokers/alpaca/connect")
def connect(db: Db, user: CurrentUser) -> dict[str, str]:
    """Where to send the customer: Alpaca's own sign-in page, for a paper account."""
    return {"url": connections.start(db, user.key, get_clock().now())}


@router.delete("/brokers/alpaca")
def disconnect(db: Db, user: CurrentUser) -> dict[str, Any]:
    connections.disconnect(db, user.key, get_clock().now())
    return connections.status(db, user.key)


@router.post("/brokers/alpaca/live/connect")
def connect_live(db: Db, user: CurrentUser) -> dict[str, str]:
    """Where to send an invited customer: Alpaca's own sign-in page, for a live (real-money) account. Anyone else:
    404."""
    return {"url": connections.start(db, user.key, get_clock().now(), live=True)}


@router.delete("/brokers/alpaca/live")
def disconnect_live(db: Db, user: CurrentUser) -> dict[str, Any]:
    """Disconnects the live account and turns real money off (its runs stop; nothing is sold)."""
    connections.disconnect_live(db, user.key, get_clock().now())
    return connections.status(db, user.key)


@router.get("/brokers/alpaca/callback", response_class=HTMLResponse)
def callback(db: Db, state: str = "", code: str = "", error: str = "") -> HTMLResponse:
    """Alpaca sends the customer back here (the redirect address registered with Alpaca). No login header comes
    with it: `state` says whose sign-in it was."""
    if error or not code or not state:
        return _page("Not connected", "The sign-in at Alpaca was cancelled or didn't finish. Try again from Osprey.")
    try:
        live = connections.finish(db, state, code, get_clock().now())
    except ApiError as e:
        return _page("Not connected", e.message, 400)
    except BrokerError as e:
        log.warning("alpaca sign-in failed: %s", e.status)
        return _page("Not connected", e.message, 400)
    if live:
        return _page("Connected", "Your real-money Alpaca account is connected. Close this page to go back to Osprey. "
                                  "Real money stays off until you turn it on in Account and type REAL MONEY.")
    return _page("Connected", "Your Alpaca paper account is connected. Close this page to go back to Osprey: your "
                              "stock orders now go to your own paper account.")


def _page(title: str, body: str, status: int = 200) -> HTMLResponse:
    t, b = html.escape(title), html.escape(body)
    return HTMLResponse(
        f"<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width'>"
        f"<title>{t}</title></head><body style='font-family:sans-serif;max-width:32em;margin:3em auto;padding:0 1em'>"
        f"<h1>{t}</h1><p>{b}</p><p><a href='/'>Back to Osprey</a></p></body></html>", status_code=status)


class LinkBody(BaseModel):
    broker: str = Field(max_length=40)  # an id from GET /brokers/linked
    reconnect: str | None = Field(default=None, max_length=64)  # a link that stopped working


@router.get("/brokers/linked")
def linked(db: Db, user: CurrentUser) -> dict[str, Any]:
    """The brokers you can connect through SnapTrade, and those you have, with their cash and holdings."""
    return brokerlinks.status(db, user.key, get_clock().now())


@router.post("/brokers/linked/connect")
def link(body: LinkBody, db: Db, user: CurrentUser) -> dict[str, str]:
    """Where to send the customer: SnapTrade's connect page for that broker."""
    return {"url": brokerlinks.connect(db, user.key, body.broker, body.reconnect, get_clock().now())}


class StocksBody(BaseModel):
    account: str = Field(max_length=64)  # an account's id from GET /brokers/linked
    on: bool


@router.post("/brokers/linked/{link_id}/stocks")
def trade_stocks(link_id: str, body: StocksBody, db: Db, user: CurrentUser) -> dict[str, bool]:
    """Real-money stock orders go to this account from now on, or no longer do. Real money for stocks turns off."""
    brokerlinks.trade_stocks(db, user.key, link_id, body.account, body.on, get_clock().now())
    return {"ok": True}


@router.get("/brokers/linked/{link_id}/accounts/{account_id}/history")
def linked_history(link_id: str, account_id: str, db: Db, user: CurrentUser) -> list[dict[str, Any]]:
    """Money in and out of that account and its trades, newest first. SnapTrade reads them about once a day."""
    return brokerlinks.history(db, user.key, link_id, account_id)


@router.delete("/brokers/linked/{link_id}")
def unlink(link_id: str, db: Db, user: CurrentUser) -> dict[str, bool]:
    brokerlinks.disconnect(db, user.key, link_id, get_clock().now())
    return {"ok": True}
