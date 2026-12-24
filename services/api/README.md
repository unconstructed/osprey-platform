# osprey-api

The app's API: accounts, the trade router and risk checks, the scheduler, the ledger, inbox and tax export, real-money
stocks (Alpaca), the owner's real-money crypto (Base), and a separate paper account for anyone who opens one
(`pretend.py`). `PRETEND_MONEY=1` puts pretend money and the pretend bank back on people's own books, for tests only.
The contract is `docs/alpha-spec.md`.

## Run

```sh
cd services/api
uv sync
cp .env.example .env   # fill in; never commit .env
set -a; . ./.env; set +a
uv run uvicorn osprey_api.main:create_app --factory --port 8000
```

Without `DATABASE_URL` it uses `sqlite:///./osprey-dev.db`. In deployment, PostgreSQL 17
(`postgresql+psycopg://user:pass@host/db`). Tables are created at start; there are no migrations.
One worker only: the scheduler thread and the per-account locks live in the process.

## Test

```sh
uv run ruff check . && uv run mypy . && uv run pytest
```

Tests never use the network: the clock, prices, candles and Privy's JWKS are injected (`tests/conftest.py`). Some tests
write example responses to `packages/shared/fixtures/api/`.

## Layout

`src/osprey_api/`: `main.py` (create_app), `config.py`, `clock.py`, `db.py`, `models.py` (all tables), `money.py`,
`auth.py`, `prices.py`, `ledger.py`, `accounts.py`, `risklevels.py`, `scheduler.py`, `bank.py`, `taxexport.py`,
`errors.py`, `trading/`, `freepool/`, `routes/` (one `router = APIRouter()` per area).

## Internal interfaces

What the other modules call. Money is integers: `*_cents` (USD cents), `*_e12` (coin units of 1e-12); convert with
`money.to_cents(usd)`, `money.usd(cents)`, `money.qty(qty_e12)`. Times are UTC-aware; take `now` from
`clock.get_clock().now()` in routes, or the `now` a job is given.

- **Trades** (`trading.intent`, `trading.router`):
  `TradeIntent(account_id, pool, coin, side, usd_cents, source, why, mode="now", source_id=None, source_name="",
  signal_id=None, decision_key=None, price_at_decision=None, expires_at=None)`; `pool` is `"free"` or a subscription
  id. `router.submit(session, intent, now) -> SubmitResult(status, fill, approval, reason, code, duplicate)` checks,
  fills or queues, writes ledger and inbox, **and commits**. Idempotent per `(signal_id, pool)` or
  `(source, source_id, decision_key)`. `router.fill_checked(session, intent, now, price, user_key, approval_id=None)`
  fills an already-checked trade (for approving); hold `accounts.account_lock(account_id)` and commit inside it.
  `router.not_traded(session, user_key, intent, now, "blocked" | "dropped", code, reason)` records a refusal.
  `execute.traded_today_cents(session, user_key, now, mode=None)` = today's gross traded (all accounts).
- **Risk checks** (`trading.risk`, a stub for now): `check(session, intent, now, price, skip_permission=False) ->
  Verdict(status "ok" | "blocked" | "dropped", reason, code, usd_cents)`; `usd_cents` cuts a buy down. The router
  blocks stale prices before calling it and treats any exception as blocked.
- **Approvals** (`trading.approvals`): `create_approval`, `list_approvals(session, user_key, status=None)`,
  `cancel_pending(session, user_key, now, reason)`, `intent_from_approval(a)`.
- **Controls** (`trading.controls`): `pause_everything(session, user, now, reason="user", detail=None)`,
  `resume(session, user, now)`, `revoke_permission(session, user_key, now, detail)`. They don't commit.
- **Accounts and pools** (`accounts`): `account_lock(account_id)`, `current_account(session, user_key, now)`,
  `get_pool(session, account_id, key="free")`, `free_pool`, `open_pools`, `holdings(session, pool_id) -> {coin:
  qty_e12}`, `set_holding`, `move_cash(session, from_pool, to_pool, cents)`,
  `open_sleeve(session, account_id, subscription_id, cents, now)`, `close_sleeve(session, account_id,
  subscription_id, now)`, `pool_value_cents(session, pool)`, `account_value_cents(session, account_id)`,
  `snapshot(session, account_id, now)`, `value_at_or_before(session, account_id, t)`,
  `account_json(session, account, now)`.
- **Prices** (`prices.get_prices()` -> `PriceService`): `price(coin, now) -> Decimal | None` (None when older than
  90 s; refuse the trade with `prices.OFFLINE`), `quote(coin) -> Quote(price, at) | None`, `latest_prices() ->
  {coin: Decimal}`, `candles(coin, since_t=None) -> [Candle(t, open, high, low, close)]` (closed 5-minute bars,
  oldest first; same fields as `osprey_strategies.base.Bar`).
- **Ledger and inbox** (`ledger`): `add_entry(session, *, user_key, kind, title, now, detail="", account_id=None,
  why=None, fill_id=None, amount_cents=None, ref_id=None)` (kinds in `ledger.KINDS`), `add_inbox(session, *,
  user_key, kind, title, now, body="", dedupe_key=None)`. Never update or delete ledger rows.
- **Platform switches** (`models`): `kill_switch_on(session)`, `strategy_halted(session, slug)`,
  `halted_strategies(session)`, `get_setting` / `set_setting(session, key, value, now)` (`"kill_switch"`,
  `"halted:<slug>"`).
- **Risk levels** (`risklevels`): `levels()`, `get_level(id)`, `rank(id)`, `level_coins(id)`, `COINS`, `TRADE_COINS`.
- **Scheduler**: `scheduler.register(name, every_seconds, fn)` with `fn(session, now)`, at import of your module
  (add the module to `main.JOB_MODULES` if it is new); the session commits after `fn`. Tests:
  `scheduler.run_job(name, now)`, `scheduler.run_due(now)`.
- **Bank**: `bank.finish_pending(session, now, force=False, user_key=None)` (for `/dev/finish-transfers`, with
  `force=True`), `bank.bank_json(session, user_key)`.
- **Routes**: `from ..auth import CurrentUser, Db` (`user: CurrentUser`, `db: Db`); raise `errors.ApiError(status,
  code, message)` or `errors.bad_request(code, message)`. `/api/internal/*`, `/api/admin/*` and `/api/dev/*` routers
  get their token check in `main.py`.
- **Tests** (`tests/conftest.py`): fixture `env` (`env.client`, `env.device_client()`, `env.privy_client(sub)`,
  `env.privy.token(...)`, `env.set_price(coin, price)`, `env.advance(seconds=...)`, `env.clock`, `env.feed.bars`,
  `env.session()`), fixture `user` (a device-user client), `ENGINE_TOKEN`, `ADMIN_TOKEN`, `save_fixture(name, data)`.
