# osprey-engine

The Osprey testnet alpha engine: one NautilusTrader `LiveNode` per **placeholder** strategy (not tested by the lab),
trading a **pretend** model account, one for Your own mix (`own-mix`, no model account), and **engine-stocks**
(`stock-mix`) for every stock mix and stock rule (below). The engine is the only place a strategy decides: for its
model account, and for every customer on their own settings. No real money, no keys.

Each crypto process:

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

Strategies: `cash-first-mix`, `steady-mix`, `dip-buy-btc`, `momentum-bold`, `momentum-explorer`, `own-mix`, and
`stock-mix` (engine-stocks). Stop with Ctrl-C (the Docker image uses SIGINT as its stop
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
  `{ startedAt, startUsd, valueUsd, maxDrawdownPct, targets, at }`, plus the model account's trades since start for the
  live vs backtest check: `version` (the strategy's version, `version.py`), `trades` (orders filled), `tradedUsd`,
  `feesUsd` and `slippageUsd` (what the fill prices cost against the price each order was sized at).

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

## The expected band (live vs backtest check)

`python -m osprey_engine.band --strategy <slug>` backtests a crypto strategy's model account on its default settings
over past 5-minute Coinbase candles (`backtest.py`: the same `ModelAccountStrategy`, timing and 0.3% fee as live, in
a Nautilus `BacktestEngine`), then resamples its daily returns into 2,000 one-year paths (stationary block bootstrap,
blocks of about 20 days, fixed seed). For each day 1 to 365 it keeps the 1st, 5th, 50th and 95th percentile of the
return since start and the 95th percentile of the worst fall so far (on daily closes; the API measures the live
fall the same way), plus the trades of the first day (the start position, `startTrades`), the expected trades after
it and fees per 30 days, and the cost of a trade. It POSTs that band to `{API_URL}/internal/bands/{slug}` (`ENGINE_TOKEN`), or writes it to
a file with `--out`. Only candles that closed before `--end` (default: the start of today, UTC) are used.

On the dev box the install does this after every update: a one-off `bands` container runs `--strategy all
--if-missing --days 90` (each crypto strategy whose current version has no band yet). Options: `--strategy all`,
`--if-missing`, `--days` (default 1,095, three years), `--end YYYY-MM-DD`, `--out band.json`. Run it once per strategy
version (`version.py`: a hash of the strategy's code and default settings): after a change to a strategy, run it again
for that strategy. Three years take about a minute for a two-coin strategy and a few minutes for momentum (9 coins),
plus about 1,000 Coinbase requests a coin. The API judges each model account against its version's band once a day
(`services/api`, `drift.py`).

## engine-stocks (`--strategy stock-mix`)

One process for the five Osprey stock mixes, Your own stock mix and the stock rules (`stocks.py`), on daily bars.
The lab's plain mixes (placeholder rules); pretend money on Alpaca paper accounts. It never holds a broker key: the API owns the
books, the trading window, the risk checks and the orders, and reads Alpaca's daily bars for it.

- A bare Nautilus `LiveNode` (no data or execution client) runs `StockHost`, a strategy with a 5-second timer. Each
  tick it takes the outbox's newest work list (`GET /internal/strategies/stock-mix/work`: each running mix with its
  settings, state, `asOf` and its book at the last close) and `StockDesk` calls `stock_mix.decide()` once per
  (run, rev) with SPY's closes up to `asOf`. Every decision goes to `POST /internal/decisions`; a quiet session is
  sent too, with `targets: null`, so its state (month, drop guard) is kept and the run is done for the session. A
  run still listed with the same rev 15 minutes on is decided again (same inputs, same decision).
- Stock rules (step 5) come in the same work list with `kind: "rule"`: `{kind, id, rev, asOf, rule: {template,
  symbols, params, since}, state, facts}`. The desk waits until every symbol's closes are here, calls
  `stock_rules.decide()` and posts `{subscriptionId, rev, state, targets: null, reason: null, actions, at}`; no
  actions is a state-only decision. Items without `kind` are mixes, as before.
- `StockWorker`, a thread, does the network work so the timer never waits: SPY's last 240 closes for each new
  `asOf` (`GET /internal/stocks/daily`; a run waits while it has fewer than 220), each rule symbol's last 240 closes
  (up to 40 symbols a request; a symbol with no bars is kept as none, not asked again that session), and Test it
  first: every 5 s `POST /internal/stocks/tests/claim`, then the test's daily bars (its holdings, BIL with gain
  protection, SPY; or a rule's symbols and SPY; 2,820 sessions), the run, and `POST /internal/stocks/tests/{id}` with
  the result or the reason it couldn't run. A claimed test is `{id, settings, end}` (a mix; `kind: "mix"` may be
  given) or `{id, kind: "rule", rule, end}`. One test at a time. A broker or network problem posts nothing: the API
  offers the test again.
- **Test it first** (`stocktest.py`): a Nautilus `BacktestEngine` with the same `decide()`. Each stock is a
  synthetic currency pair (`S00X/USD`, ... by position: Nautilus's Equity holds whole shares only, and a ticker plus
  X can clash with a coin Nautilus knows, like AVAX). It decides after each session's close on the book at that
  close and trades at the next session's opening quote: sells first, buys when they have filled, sized to the cash.
  Costs: 5 bp a side, 1 bp for SPY, QQQ and DIA (placeholders, lab `config/costs_stocks.yaml`). 10,000 USD,
  10 years after a 220-session warm-up for the S&P 500's 200-day average, shorter when a holding is younger (it is
  listed), and refused under a year ("Not enough history: XYZ has only 8 months of prices here."). The result:
  end value, yearly return and worst drop for the mix and for SPY bought and held (1 bp in), weekly points from
  10,000, the trades and the cost. It runs in the worker thread: rc9 can't run a backtest inside a LiveNode callback.
  The data goes in a year at a time and closed orders are purged, so memory stays flat over 10 years.
- **Test it first for a stock rule** (`run_rule_test`, `RuleTestStrategy`): the same engine and costs, with
  `stock_rules.decide()` after each close on facts built as the API builds them (the account's cash and shares and
  the rule's own fills; for Take profit and Trailing stop your shares and what you paid). No S&P 500 warm-up: each
  symbol's 240 closes before the first session come from the bars. A rule that buys starts with its money in cash;
  Take profit and Trailing stop with 10,000 USD of the shares they watch, bought at the second session's open. The
  S&P 500 line starts with the same money. A rule that trades over 10,000 times is stopped with a reason ("This rule
  trades too often to test ...").
- Nautilus's logger serves the whole process, so this node logs at WARNING (a test's orders would fill the log);
  the engine's own lines (each decision batch, each test) go through Python's logging at INFO.

## Memory

Measured here (live smoke run, Linux x86-64): about 150 MB RSS for `steady-mix` (2 coins) and about 160 MB for
`momentum-bold` (8 coins), flat over the run. Most of it is Nautilus itself (its Coinbase client loads all ~900
Coinbase products); the bars are a few hundred KB. Six crypto engines need roughly 0.6 to 1 GB on the 2 GB dev box
(six times the per-engine figures; not measured with all six running). Deciding for customers adds almost
nothing: the work list is a few hundred bytes per subscription and one decision takes 0.01 to 0.06 ms.

engine-stocks (measured here, RSS, against a stand-in API): about 105 MB idle. A Test it first of 30 holdings over
10 years (about 6,700 trades) takes about 2 seconds and peaks at about 285 MB; afterwards the process stays near
245 MB (Python and Nautilus keep the memory for the next test), and repeated tests stay at that level. A 5-holding
test takes about 0.5 s. Its compose limit is 384 MB. A stock rule's test (at most 10 symbols and SPY) peaks lower
than the 30-holding mix test: measured in a bare Python process (no LiveNode), 120 to 180 MB against 205 MB for the
30-holding mix test. A rule on 10 volatile stocks that trades about 1,000 times in 10 years takes 5 to 8 s; one that
trades 10,000 times (where a rule test stops) about 50 s.

## Checks

```sh
uv run ruff check . && uv run mypy . && uv run pytest
```

- `tests/test_parity.py`: replays real Coinbase candles (`tests/fixtures/bars-2026-11-26.csv`, BTC/ETH/SOL, 3 days)
  through a Nautilus `BacktestEngine` with the same `ModelAccountStrategy` class and checks its decisions equal
  `decide()` called directly, for each strategy; also that the backtest's model account holds the targets, and
  that a customer on their own settings (work list in, decisions out) gets exactly `decide()`'s decisions.
- `tests/test_stock_desk.py`: engine-stocks' desk (each run and rev once, state-only decisions, a run waiting for
  SPY), the host deciding from memory only, the worker (SPY once per session, one test at a time, results, errors,
  retries, no token in logs), the outbox carrying it all, and `--strategy stock-mix`.
- `tests/test_stock_desk.py` also covers rule items (decided on their symbols' closes, actions posted, waiting for
  closes, a bad rule not stopping the others), the batched rule closes and rule test claims.
- `tests/test_stock_test.py`: Test it first's measures on a known 30% fall, SPY bought and held, weekly points, a
  young holding, the under-a-year refusal, and a test run from a thread while a LiveNode ticks; for rules, the start
  money of both kinds, the S&P 500 with the same money and sessions, the refusals and the trade limit.
- `tests/test_stock_rule_parity.py`: for each stock rule template, the backtest's decisions equal a plain loop that
  calls `stock_rules.decide()` directly, and the frozen `tests/fixtures/stock-rule-decisions.json` (on the same
  synthetic prices). Remake them on purpose with `uv run python tests/test_stock_rule_parity.py`.
- `tests/test_stock_parity.py`: for each Osprey stock mix (as version 1 ran it, and version 3) and an own mix with
  the drop guard, the backtest's
  decisions equal a plain simulator's that calls `decide()` directly, and the frozen
  `tests/fixtures/stock-mix-decisions.json`. The prices (`tests/fixtures/stock-daily.json`) are seeded synthetic
  data, about 11 years with a 2008-like and a 2020-like fall; not real prices. Remake the decisions on purpose with
  `uv run python tests/test_stock_parity.py`.
- `tests/test_units.py`: bars and gap filling, warm-up paging, signal and status bodies, order planning, the desk
  (once per bar per subscription, waits for the API after a decision), and the outbox (httpx `MockTransport`,
  injected clock): retries, backoff, expiry, the work list, no token in logs.

Tests never use the network.
