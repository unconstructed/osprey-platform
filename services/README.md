# Osprey backend (testnet alpha, pretend money)

Three Python packages: `strategies` (the placeholder decision functions), `api` (FastAPI, scheduler, SQLite or
Postgres) and `engine` (one NautilusTrader process per strategy, posting signals and each customer's decisions to the API). The contract is
`docs/alpha-spec.md`. Pretend money at live Coinbase prices only; nothing here touches a real wallet or bank.

## Run it locally

You need Python 3.13 and `uv`. From the repo root:

```sh
# 1. Once: install, and make a git-ignored .env with fresh tokens (never commit it).
(cd services/api && uv sync) && (cd services/engine && uv sync)
cp services/api/.env.example services/api/.env
# Edit services/api/.env: DEV_TOOLS=1, and ENGINE_TOKEN and ADMIN_TOKEN each set to the output of
#   python3 -c 'import secrets; print(secrets.token_urlsafe(32))'

# 2. The API on http://localhost:8000/api (SQLite file services/api/osprey-dev.db unless DATABASE_URL is set).
#    No migrations: a database file made by an older version may not fit (one made before 30 Nov 2026, 13:00 UTC
#    fails every new sign-up and keeps the old $2,500 a trade limit). Delete it; the money in it is pretend.
cd services/api && set -a && . ./.env && set +a
uv run uvicorn osprey_api.main:create_app --factory --port 8000

# 3. In another terminal, one engine per strategy (cash-first-mix, steady-mix, dip-buy-btc, momentum-bold, momentum-explorer,
#    own-mix for Your own mix, and stock-mix for every stock mix and Test it first), about 150 MB each (stock-mix up to
#    about 285 MB during a test). Only a running engine decides: without it nothing of that strategy trades.
cd services/engine && set -a && . ../api/.env && set +a
API_URL=http://localhost:8000/api uv run python -m osprey_engine --strategy steady-mix
```

Check it works:

```sh
curl localhost:8000/api/health                        # {"ok":true,"pricesUpdatedAt":"..."}
curl localhost:8000/api/strategies/steady-mix         # modelAccount fills in within seconds of the engine starting
curl -X POST localhost:8000/api/dev/test-signal -H 'Content-Type: application/json' \
  -H 'X-Device-Id: 00000000-0000-4000-8000-000000000001' \
  -d '{"strategy":"steady-mix","coin":"BTC","targetShare":0.3}'   # a fake engine signal for that device's own
                                                                  # subscriptions (DEV_TOOLS=1 only)
```

Any request with an `X-Device-Id: <uuid>` header acts as a device user with 10,000 pretend USD. The web app
(`cd apps/mobile && npx expo start --web`) talks to `http://localhost:8000/api`. If your shell uses an HTTPS proxy,
add `localhost,127.0.0.1` to `NO_PROXY` so the engine reaches the API directly.

## Run everything with Docker

From the repo root, with Docker and Compose (Postgres, the API serving the web app, the seven engines):

```sh
cp .env.example .env            # fill in POSTGRES_PASSWORD, ENGINE_TOKEN, ADMIN_TOKEN (openssl rand -hex 32), DEV_TOOLS=1
docker compose up -d --build    # then open http://localhost:8000
docker compose logs -f api      # the API's log
docker compose down             # stop (add -v to delete the database too)
```

The AWS dev box runs the same file: `../deploy/devbox/README.md`.

## Checks

Run in each of `services/strategies`, `services/api` and `services/engine`:

```sh
uv run ruff check . && uv run mypy . && uv run pytest
```

Tests never use the network. The API's tests write example responses to `packages/shared/fixtures/api/`, and
`pnpm typecheck` checks them against `packages/shared/src/api.ts` (`src/contract.ts`). After changing a response,
run the API tests, then `pnpm typecheck`.

More detail: `api/README.md`, `engine/README.md`, `strategies/README.md`.
