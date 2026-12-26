"""create_app(): the API under /api, the scheduler thread, and the web app's static export at / (WEB_DIST).

Run: uv run uvicorn osprey_api.main:create_app --factory --port 8000
"""

import importlib
import logging
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from typing import Any

from fastapi import APIRouter, Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException
from starlette.responses import Response
from starlette.types import Scope

from . import auth, brokerlinks, connections, db, pretend, realmoney, scheduler, stocks
from .alpaca import AlpacaBroker, AlpacaLiveBroker, AlpacaMarket, AlpacaOAuth, key_headers
from .broker import Broker, Market
from .clock import Clock, SystemClock, set_clock
from .coinbase import gate as coinbase_gate
from .config import Settings, from_env, set_settings
from .errors import ApiError
from .prices import CoinbaseFeed, PriceFeed, PriceService, set_prices
from .realcrypto import check as real_check
from .realcrypto import gate as real_gate
from .realcrypto import worker as real_worker
from .snaptrade import SnapTrade

# Modules that register scheduler jobs at import, in run order (prices first: prices.py registers on import).
JOB_MODULES = ["accounts", "bank", "trading.approvals", "trading.controls", "trading.permission", "trading.signals",
               "trading.subscriptions", "trading.catchup", "freepool.rules",
               "freepool.recurring", "stocks", "stockmix", "stockrecurring", "topups", "drift", "coinbase.worker"]
# Routers, each `router = APIRouter()` with paths relative to /api.
CUSTOMER_ROUTES = ["health", "me", "risk_levels", "prices", "account", "trades", "activity", "inbox", "bank",
                   "tax_export", "strategies", "subscriptions", "approvals", "permission", "rules", "recurring",
                   "stock_levels", "stockmixes", "stockrules", "stock_recurring", "stocks", "brokers", "real_money",
                   "drift_page"]
# The routes a real book (X-Osprey-Book: real, realcrypto/gate.py; or coinbase, coinbase/gate.py) may use. Every other
# route refuses that header (403 not_on_real_money): the bank, dev tools and stocks.
REAL_ROUTES = {"health", "me", "risk_levels", "prices", "account", "trades", "activity", "inbox", "tax_export",
               "strategies", "subscriptions", "approvals", "permission", "rules", "recurring", "real_money"}
# A change here is refused on a person's own book (pretend.py): crypto trades on the real book or in the paper account.
# `permission` stays: stocks use it too.
PRETEND_ROUTES = {"account", "trades", "subscriptions", "approvals", "rules", "recurring"}
GUARDED_ROUTES = {"internal": auth.require_engine, "admin": auth.require_admin, "dev": auth.require_dev}
STOCK_ROUTES = {"stocks", "stockmixes", "stockrules", "stock_recurring"}  # real money for stocks: port forward only

for _m in JOB_MODULES:
    importlib.import_module(f"osprey_api.{_m}")


def _router(name: str) -> APIRouter:
    router: APIRouter = importlib.import_module(f"osprey_api.routes.{name}").router
    return router


log = logging.getLogger(__name__)


class WebApp(StaticFiles):
    """The web export. Its pages say no-cache, so a browser asks again after a redeploy instead of keeping an old
    index.html whose (content-hashed) scripts are gone. The scripts themselves cache as usual."""

    async def get_response(self, path: str, scope: Scope) -> Response:
        res = await super().get_response(path, scope)
        if res.headers.get("content-type", "").startswith("text/html"):
            res.headers["Cache-Control"] = "no-cache"
        return res


def create_app(settings: Settings | None = None, clock: Clock | None = None, feed: PriceFeed | None = None,
               fetch_jwks: Callable[[], dict[str, Any]] | None = None,
               stock_market: Market | None = None, stock_broker: Broker | None = None,
               oauth: connections.OAuth | None = None, live_broker: Broker | None = None,
               crypto_checker: real_gate.Checker | None = None,
               snap: SnapTrade | None = None) -> FastAPI:
    settings = settings or from_env()
    clock = clock or SystemClock()
    set_settings(settings)
    set_clock(clock)
    db.configure(settings.database_url)
    with db.session_scope() as s:
        importlib.import_module("osprey_api.trading.subscriptions").refresh_defaults(s)
        importlib.import_module("osprey_api.trading.subscriptions").raise_to_minimums(s, clock.now())
        importlib.import_module("osprey_api.freepool.rules").raise_to_minimums(s, clock.now())
    set_prices(PriceService(feed or CoinbaseFeed()))
    if stock_market is None and settings.alpaca_key_id and settings.alpaca_secret_key:  # else stocks are off
        headers = key_headers(settings.alpaca_key_id, settings.alpaca_secret_key)
        stock_market, stock_broker = AlpacaMarket(headers), AlpacaBroker(headers)
    stocks.set_stocks(stocks.StockService(stock_market, stock_broker))
    if oauth is None and settings.alpaca_client_id and settings.alpaca_client_secret:  # else connecting is off
        oauth = AlpacaOAuth(settings.alpaca_client_id, settings.alpaca_client_secret, settings.alpaca_redirect_uri)
    connections.set_oauth(oauth)
    if snap is None and settings.snaptrade_client_id and settings.snaptrade_consumer_key:  # else brokerlinks is off
        snap = SnapTrade(settings.snaptrade_client_id, settings.snaptrade_consumer_key)
    brokerlinks.set_snaptrade(snap)
    # The owner's real-money account (realmoney.py): made only from the owner's live key; off without it and the DID.
    if live_broker is None and settings.alpaca_live_key_id and settings.alpaca_live_secret_key:
        live_broker = AlpacaLiveBroker(key_headers(settings.alpaca_live_key_id, settings.alpaca_live_secret_key))
    realmoney.set_live(live_broker)
    with db.session_scope() as s:  # a switch left on with the config gone (or another DID) is turned off for good
        realmoney.turn_off_where_not_allowed(s, clock.now())
        real_gate.turn_off_where_not_set_up(s, clock.now())
        coinbase_gate.turn_off_where_not_set_up(s, clock.now())
        pretend.apply(s, clock.now())
    # Base mainnet, CoW Protocol and Privy for real money for crypto: one client each, asked nothing until it is turned
    # on or a swap is sent. Without the config, no check (crypto stays off) and no swap is sent.
    real_services = real_worker.from_settings(settings) if real_gate.configured() else None
    real_worker.set_services(real_services)
    if crypto_checker is None and real_services is not None:
        crypto_checker = real_check.checker(real_services.privy, real_services.chain)
    real_gate.set_checker(crypto_checker)  # the check of a person's wallet; without one crypto stays off
    logging.getLogger("httpx").setLevel(logging.WARNING)  # URLs hold keys: the RPC's, SnapTrade's
    auth.set_verifier(auth.PrivyVerifier(settings.privy_app_id, fetch_jwks))
    scheduler.reset()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        if settings.run_scheduler:
            scheduler.start(clock)
            real_worker.start(clock)
        yield
        real_worker.stop()
        scheduler.stop()

    app = FastAPI(title="Osprey API", lifespan=lifespan)
    app.add_middleware(CORSMiddleware, allow_origins=settings.allowed_origins, allow_methods=["*"],
                       allow_headers=["*"])

    @app.exception_handler(ApiError)
    async def api_error(_: Request, e: ApiError) -> JSONResponse:
        return JSONResponse(e.body(), status_code=e.status)

    @app.exception_handler(RequestValidationError)
    async def invalid(_: Request, e: RequestValidationError) -> JSONResponse:
        return JSONResponse(ApiError(422, "invalid_request", "Some details are missing or not valid.").body(), 422)

    @app.exception_handler(HTTPException)
    async def http_error(_: Request, e: HTTPException) -> JSONResponse:
        msg = "We couldn't find that." if e.status_code == 404 else "That request didn't work."
        return JSONResponse(ApiError(e.status_code, "not_found" if e.status_code == 404 else "http_error",
                                     msg).body(), e.status_code)

    off_book = [Depends(auth.not_on_real_book)]
    for name in CUSTOMER_ROUTES:
        local = [Depends(auth.real_stocks_local_only)] if name in STOCK_ROUTES else []
        gone = [Depends(pretend.refuse)] if name in PRETEND_ROUTES else []
        if name == "bank":
            gone = [Depends(pretend.refuse_bank)]
        app.include_router(_router(name), prefix="/api",
                           dependencies=[*([] if name in REAL_ROUTES else off_book), *local, *gone])
    for name, guard in GUARDED_ROUTES.items():  # every /api/internal, /api/admin, /api/dev route needs its token
        app.include_router(_router(name), prefix="/api", dependencies=[*off_book, Depends(guard)])
    if settings.web_dist:
        app.mount("/", WebApp(directory=settings.web_dist, html=True), name="web")
    return app
