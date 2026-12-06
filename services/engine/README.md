# osprey-engine

The Osprey testnet alpha engine: one NautilusTrader `LiveNode` per **placeholder** strategy (not tested by the lab),
trading a **pretend** model account, and one for Your own mix (`own-mix`, no model account). The engine is the only
place a strategy decides: for its model account, and for every customer on their own settings. No real money, no
keys.

Each process:

- warms up from Coinbase's public REST candles (`api.exchange.coinbase.com`, 5-minute bars, `history_hours` of the
  strategy plus an hour);
- streams 5-minute candles from Coinbase with Nautilus's own Coinbase data client (public WebSocket, no keys);
- trades a Nautilus **Sandbox** account as the strategy's model account: 10,000 pretend USD, fee 0.3% (placeholder
  for Base swap costs), market orders;
- runs one Nautilus `Strategy` (`ModelAccountStrategy`): 10 seconds after each 5-minute bar ends it closes the bar for
  all the strategy's coins, calls the strategy's `decide()` with the default settings, trades the model account to
  the new targets (sells first, then buys), and POSTs a signal for each coin whose target changed;
- POSTs the model account's status every 5 minutes.

## Run

```sh
cd services/engine
uv sync
API_URL=http://localhost:8000/api ENGINE_TOKEN=... uv run python -m osprey_engine --strategy steady-mix
```

Strategies: `cash-first-mix`, `steady-mix`, `dip-buy-btc`, `momentum-bold`, `momentum-explorer`. Stop with Ctrl-C (the Docker image uses SIGINT as its stop
signal). Docker, from the repo root:

```sh
docker build -f services/engine/Dockerfile -t osprey-engine .
docker run --rm -e STRATEGY=dip-buy-btc -e API_URL=http://api:8000/api -e ENGINE_TOKEN=... osprey-engine
```

| Env | Meaning |
|---|---|
| `STRATEGY` | the strategy slug (or `--strategy`) |
| `API_URL` | the API base, including `/api` (default `http://localhost:8000/api`) |
| `ENGINE_TOKEN` | sent as `Authorization: Bearer ...` to `/api/internal/*`; never logged. Unset: the API refuses |
| `HTTPS_PROXY` | optional; passed to Nautilus's Coinbase client (httpx reads it itself). Not needed on the dev box |

## What it sends

- `POST {API_URL}/internal/signals` with `{ "signals": [Signal, ...] }` (`packages/shared` `Signal`):
  `id`, `strategy`, `coin`, `direction`, `targetShare`, `reason`, `priceAtDecision`, `createdAt`,
  `expiresAt` (created + 15 minutes).
- `POST {API_URL}/internal/model-accounts/{slug}` every 5 minutes with
  `{ startedAt, startUsd, valueUsd, maxDrawdownPct, targets, at }`.

The API may be down: signals wait in memory until they expire and are retried with backoff (2 s doubling, at most
60 s); only the newest status is kept. A 4xx other than 408/429 is logged and dropped (retrying won't fix a wrong
token or body). The engine never stops because of the API.

## Behaviour worth knowing

- **Bars.** Coinbase's WebSocket candles are updates of the forming candle (stamped with its start). The strategy
  keeps the latest state per coin and closes it on its own 5-minute timer, so `decide()` sees the same closed bars
  live and in a backtest. Five minutes without a trade get a flat bar at the last close (Coinbase sends no candle
  then). `now` passed to `decide()` is the closed bar's end.
- **Coins Coinbase doesn't list** are left out (logged at start: warm-up 404, or no Nautilus instrument). Today all
  12 coins we trade are listed (Your own mix can hold any of them).
- **Restart = fresh start for the model account only.** The model account, its `decide()` state and the peak for
  the drawdown live in memory; a restart begins again at 10,000 pretend USD with a "Starting position" decision on
  the warm-up history. Customers lose nothing: their settings and state come from the API with every work list.
- **Customers on their own settings** (`desk.py`). Every 5 seconds the outbox fetches
  `GET /internal/strategies/<slug>/work` (only while no decision waits to be sent). On every bar close, and every
  5 seconds for subscriptions that are new or whose settings changed, the Nautilus strategy calls `decide()` for
  each one with its settings and state on the engine's bars and sends `POST /internal/decisions`. Each decision
  carries the list's `rev`; the API drops one made from older settings or state, and the engine decides again
  from the next list. With no engine running, these subscriptions do not trade.
- **First trade.** The warm-up decision trades as soon as every coin has a live price (normally within a second).
  A refused model-account order is tried again at the next bar close.

## Memory

Measured here (live smoke run, Linux x86-64): about 150 MB RSS for `steady-mix` (2 coins) and about 160 MB for
`momentum-bold` (8 coins), flat over the run. Most of it is Nautilus itself (its Coinbase client loads all ~900
Coinbase products); the bars are a few hundred KB. Six engines need roughly 0.6 to 1 GB on the 2 GB dev box
(six times the per-engine figures; not measured with all six running). Deciding for customers adds almost
nothing: the work list is a few hundred bytes per subscription and one decision takes 0.01 to 0.06 ms.

## Checks

```sh
uv run ruff check . && uv run mypy . && uv run pytest
```

- `tests/test_parity.py`: replays real Coinbase candles (`tests/fixtures/bars-2026-11-26.csv`, BTC/ETH/SOL, 3 days)
  through a Nautilus `BacktestEngine` with the same `ModelAccountStrategy` class and checks its decisions equal
  `decide()` called directly, for each strategy; also that the backtest's model account holds the targets, and
  that a customer on their own settings (work list in, decisions out) gets exactly `decide()`'s decisions.
- `tests/test_units.py`: bars and gap filling, warm-up paging, signal and status bodies, order planning, the desk
  (once per bar per subscription, waits for the API after a decision), and the outbox (httpx `MockTransport`,
  injected clock): retries, backoff, expiry, the work list, no token in logs.

Tests never use the network.
