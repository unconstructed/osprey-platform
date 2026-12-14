"""`python -m osprey_engine --strategy <slug>`: one Nautilus LiveNode for one strategy.

Coinbase public market data (no keys) in, a Sandbox model account (pretend 10,000 USD, 0.3% placeholder fee)
traded on the default settings, signals and status out to the Osprey API. On the same bars it decides for every
customer on their own settings and sends those decisions to the API too. `own-mix` has no model account: its
engine only decides for customers. `stock-mix` runs engine-stocks instead (stocks.py): the stock mixes, decided once
a session on daily bars, and Test it first."""

from __future__ import annotations

import argparse
import logging
import os
import threading
import time
from decimal import Decimal
from pathlib import Path

import httpx
from nautilus_trader.adapters.coinbase import (
    COINBASE,
    CoinbaseDataClientConfig,
    CoinbaseDataClientFactory,
    CoinbaseEnvironment,
)
from nautilus_trader.adapters.sandbox import SandboxExecutionClientConfig, SandboxExecutionClientFactory
from nautilus_trader.common import Environment, LoggerConfig, LogLevel
from nautilus_trader.execution import MakerTakerFeeModel
from nautilus_trader.live import LiveNode
from nautilus_trader.model import AccountId, AccountType, Money, OmsType, TraderId
from osprey_strategies import ALL, by_slug

from . import stocks
from .api import Outbox
from .bars import BarBook, closed_boundary
from .coinbase import fetch_history
from .strategy import FEE_RATE, USD, VENUE, ModelAccountStrategy

START_USD = 10_000.0  # pretend money
ALIVE_FILE = Path("/tmp/osprey-engine-work")  # touched when the API answers with the work list (compose.yaml)
log = logging.getLogger("osprey_engine")


def build_node(strategy: ModelAccountStrategy) -> LiveNode:
    fee = Decimal(str(FEE_RATE))
    node = (
        LiveNode.builder("OSPREY-ENGINE", TraderId.from_str("OSPREY-001"), Environment.SANDBOX)
        .with_logging(LoggerConfig(stdout_level=LogLevel.INFO))
        .with_reconciliation(reconciliation=False)  # the model account lives in this process only
        .add_data_client(
            None,
            CoinbaseDataClientFactory(),
            CoinbaseDataClientConfig(
                environment=CoinbaseEnvironment.LIVE,
                proxy_url=os.environ.get("HTTPS_PROXY") or None,  # unset in deployment; set in some sandboxes
            ),
        )
        .add_simulated_exec_client(
            COINBASE,
            SandboxExecutionClientFactory(),
            SandboxExecutionClientConfig(
                venue=VENUE,
                starting_balances=[Money(START_USD, USD)],
                account_id=AccountId.from_str("COINBASE-MODEL-001"),
                oms_type=OmsType.NETTING,
                account_type=AccountType.CASH,
                fee_model=MakerTakerFeeModel(maker_rate=fee, taker_rate=fee),
            ),
        )
        .build()
    )
    node.add_strategy(strategy)
    return node


def main(argv: list[str] | None = None) -> int:
    slugs = ", ".join([*(e.spec.slug for e in ALL), stocks.ENGINE_SLUG])
    parser = argparse.ArgumentParser(prog="python -m osprey_engine", description="Run one strategy.")
    parser.add_argument("--strategy", default=os.environ.get("STRATEGY"), help=f"one of: {slugs} (or STRATEGY)")
    args = parser.parse_args(argv)
    if not args.strategy:
        parser.error(f"pick a strategy with --strategy or STRATEGY: {slugs}")
    if args.strategy == stocks.ENGINE_SLUG:  # engine-stocks: every stock mix, on daily bars
        return stocks.main()
    try:
        entry = by_slug(args.strategy)
    except KeyError:
        parser.error(f"unknown strategy {args.strategy!r}; pick one of: {slugs}")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)  # its request lines would repeat every second

    api_url = os.environ.get("API_URL", "http://localhost:8000/api")
    token = os.environ.get("ENGINE_TOKEN", "")
    if not token:
        log.warning("ENGINE_TOKEN is not set, so the API will refuse signals")
    spec = entry.spec
    log.info("Starting %s (pretend money); warming up %d hours", spec.slug, spec.history_hours)

    boundary = closed_boundary(time.time())
    with httpx.Client(timeout=15.0) as http:
        history, missing = fetch_history(http, list(spec.coins), spec.history_hours, boundary)
    book = BarBook([c for c in spec.coins if c not in missing], keep=(spec.history_hours + 2) * 12, boundary=boundary)
    for coin, bars in history.items():
        book.load(coin, bars)
    log.info("Warm-up: %s", ", ".join(f"{c} {len(book.closed[c])} bars" for c in book.coins))

    outbox = Outbox(api_url, token, spec.slug, alive=ALIVE_FILE)
    stop = threading.Event()
    threading.Thread(target=outbox.run, args=(stop,), name="outbox", daemon=True).start()
    node = build_node(ModelAccountStrategy(entry, book, outbox, start_usd=START_USD))
    try:
        node.run()  # until Ctrl-C / SIGINT
    finally:
        stop.set()
        outbox.flush()
        node.dispose()
    return 0
