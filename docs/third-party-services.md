# Outside services and tools: what we use, how, and why

Every company, service and major open-source tool Osprey depends on, across both repos: this one
(`osprey-platform`, the app and its backend) and the lab (`unconstructed/osprey`, data, backtests and strategy
approval). For how the pieces connect, see [architecture.md](architecture.md); this page is the list of who we
rely on.

- **Last checked:** 2026-12-16, against `osprey-platform` at `3c4d349` plus the owner's real-money stock account and the lab at `d23ecad`.
- **Kept current by** the `system-architect` agent (`.claude/agents/system-architect.md`) and by anyone who adds,
  drops or changes an outside service (CLAUDE.md, rule 6).
- **No secrets here.** Where a service needs a key, this page says where the key lives, never its value.
- **Status:** **Built** means the code calls it today. **Set up** means it exists but nothing uses it yet.
  **Planned** means it is in the plan and not built.

## 1. Services the app and backend talk to (osprey-platform)

| Service | Status | What it does for us | How we use it | Why this one | Key or account, and where it lives |
|---|---|---|---|---|---|
| **Privy** | Built (web) | Login by email and a crypto wallet for each customer, without us ever holding a private key | The app signs people in with Privy's React SDK (`@privy-io/react-auth`) and Privy makes an embedded wallet on Base Sepolia. Every API request then carries Privy's login token; the API checks it with Privy's public keys (fetched from `auth.privy.io`, kept an hour). Later: Privy signs auto-trades under a policy that lives inside Privy | Easiest safe wallet: keys stay with Privy, customers never see a seed phrase, and a policy can limit what our own server may sign | Public App ID in `apps/mobile/src/config.ts` and `PRIVY_APP_ID`. The App Secret is not used yet; when it is, it goes in AWS Secrets Manager |
| **Coinbase Exchange (public data)** | Built | Live crypto prices | The API asks `api.exchange.coinbase.com` for each coin's latest price every 15 seconds and 5-minute candles every 5 minutes, plus price history for the app's charts. The six crypto engines also call Coinbase themselves: past candles over REST to warm up at start, and a live feed through NautilusTrader's Coinbase data client. engine-stocks never calls Coinbase | Free, no key, reliable, and the closest big exchange to prices on Base | None |
| **Alpaca** | Built (paper; live for the owner only) | Stock trading and stock market data | Osprey's own **paper** account holds Demo stocks' cash, holdings and orders (`paper-api.alpaca.markets`). Market data (quotes, bars, market hours, the list of stocks) comes from `data.alpaca.markets`: the free IEX feed, and daily bars from SIP. Customers can connect their own paper account by Alpaca's sign-in (OAuth at `app.alpaca.markets` and `api.alpaca.markets`). The owner's own **live** account (real money, owner only, capped at 100 USD a trade and 500 USD in stocks; CLAUDE.md rule 3) trades at `api.alpaca.markets`, only through a separate live broker made from the owner's live key, behind the allowlist and a switch | A broker made for apps, with free paper accounts and free data; the owner chose "Alpaca first" (`docs/stocks-plan.md`, decision 2) | Osprey's paper key and the OAuth app's client ID and secret in the dev box's root-only `/opt/osprey/.env`. Customers' tokens in Postgres, encrypted with `BROKER_TOKEN_KEY`. The owner's live key (`ALPACA_LIVE_KEY_ID`, `ALPACA_LIVE_SECRET_KEY`) also only in `/opt/osprey/.env` |
| **Base (blockchain), through a public RPC** | Built (testnet) | Where customers' real coins live | The web app reads test ETH and test USDC balances from `sepolia.base.org` with `viem`, and sends test USDC through Privy. Demo trades never touch the chain | Base is cheap and has USDC; the free public RPC is enough for testing | None today. A paid RPC provider (key in Secrets Manager) is planned for real money |
| **Basescan, Circle faucet** | Built (links only) | A block explorer, and free test USDC | The app links to `sepolia.basescan.org` to show a transaction, and to `faucet.circle.com` so testers can get test USDC | Free and standard for Base Sepolia | None |
| **Cloudflare quick tunnel** | Built (testing only) | A temporary public `https://...trycloudflare.com` address for the dev box | `deploy/devbox/tunnel.sh` starts the `cloudflared` container in Docker Compose, which points the address at the API. Used to open the app on a phone | Free, no account, and the dev box keeps no inbound ports open | None |
| **Amazon Web Services (AWS, us-east-1)** | Built | Where the backend runs | One small server (EC2 `t4g.small`, the "dev box") runs everything in Docker Compose. Session Manager gets you in (no SSH). An S3 bucket holds Terraform's state. KMS, Secrets Manager (three empty slots) and an SQS trade queue are **set up but unused**. RDS (Postgres) and ElastiCache (Valkey) modules exist for prod | One cloud for everything; the owner chose AWS. Dev is kept to about 19 USD a month (`infra/README.md`) | The owner's AWS login and the `osprey-dev` profile. Nothing in code |
| **0x Swap API** | Planned (app) | Finds the best price for a swap on Base | The trade router will ask 0x for a quote and Privy will sign the swap. The lab already reads 0x quotes to measure costs (section 2) | One API that searches every pool on Base | Will go in Secrets Manager |
| **Coinbase Onramp and MoonPay** | Planned | Customers move real dollars in and out | The API opens a session with the partner; the customer pays them; USDC lands in their Privy wallet | Licensed partners handle bank and card details, so we never store them | Will go in Secrets Manager |
| **SnapTrade** | Planned (paid feature) | One API for about 20 more stock brokers | Plugs into the same broker plug Alpaca uses | One integration instead of one per broker; paid per customer, so it waits for the subscription (`docs/stocks-plan.md`, decision 22) | Will go in Secrets Manager |
| **Expo push** | Planned | Phone notifications | The API will send pushes through Expo's free push service | Comes with Expo | Expo account |

## 2. Data and services the lab uses (unconstructed/osprey)

The lab only reads. It never places an order. Its allowed hosts are listed in `lab/data/`.

| Service | What it gives the lab | Why | Key |
|---|---|---|---|
| **Kraken** (`assets.kraken.com`, `api.kraken.com`) | Full downloadable crypto candle history | Free, long history; the lab's main source | None |
| **Binance public data** (`data.binance.vision`, and its S3 file list) | Zipped candles from 2017, plus futures data | Free second source, more coins | None |
| **Coinbase Exchange** (`api.exchange.coinbase.com`) | Recent candles to cross-check | Closest to prices on Base | None |
| **0x Swap API** (`api.0x.org`) | Price quotes at several trade sizes, read only | Measures real swap costs for `config/costs.yaml` | Free key in `.env`, never in code |
| **Base mainnet public RPC** (`mainnet.base.org`) | Gas prices and pool prices, read only | Measures gas and the gap between Base and Coinbase | None |
| **Kenneth French data library** (`mba.tuck.dartmouth.edu`) | US stock market returns back to 1926 | Free, the standard long stock history | None |
| **FRED** (`fred.stlouisfed.org`) | Interest rates and bond yields | Free, official | None |
| **Tardis, CoinAPI** | Planned only, paid | Tick data, if a strategy ever needs it | Owner must approve first |

## 3. Software we build on (open source and free tools)

Not outside services (nothing is sent to them), but the main building blocks.

| Tool | Where | What for |
|---|---|---|
| **Expo, React Native, React** | App | One codebase for iPhone, Android and web. EAS Build (Expo's cloud builder) is planned for the phone build |
| **viem** | App | Reads the Base blockchain |
| **FastAPI, Uvicorn, SQLAlchemy, psycopg, Pydantic, PyJWT, httpx** | App API | The web API, the database layer, checking Privy tokens, calling outside services |
| **NautilusTrader** (v2.0.0rc9) | Engines and lab | The trading engine: backtests in the lab, and the strategy engines in production, on the same code |
| **Postgres 17** | Backend | The database: accounts, trades, the ledger |
| **Valkey 8** (Redis-compatible) | Backend | Set up, unused. Planned: live prices and queues |
| **Docker Compose** | Dev box | Runs the database, the API and the seven engines on one server |
| **Terraform** | `infra/` | Builds the AWS pieces from code |
| **pnpm, uv** | Both repos | Installers for JavaScript and Python packages |
| **Optuna, MLflow, LightGBM, pandas, numpy, scikit-learn, DuckDB, Polars** | Lab | Parameter search, logging trials, prediction models, data work |
| **GitHub** | Both repos | Code, pull requests, history |

## 4. How the backend network works and talks (testnet alpha)

```
 Phone or browser
    |  https (Cloudflare quick tunnel)  or  http://localhost:8000 (Session Manager port forward)
    v
 AWS dev box (EC2, public subnet, NO inbound ports; VPC 10.10.0.0/16)
 └─ Docker Compose network
      api:8000  (FastAPI; also serves the web app; port bound to 127.0.0.1 only)
        ├─ postgres:5432      (only the API reads or writes it)
        ├─ valkey             (started by the box's own setup, unused)
        └─ 7 engines  ── call the API at http://api:8000/api with ENGINE_TOKEN; never touch the database
    outbound only (https) ──> API: Coinbase, Alpaca, Privy keys
                              crypto engines: Coinbase (warm-up candles, live feed)
                              engine-stocks: nothing but the API
```

- **Nothing comes in from the internet.** The server's firewall (security group) allows no inbound traffic. People
  reach the app either through an AWS Session Manager port forward or a Cloudflare tunnel, both of which the
  server opens outward.
- **The API is the only door to the data.** The app talks only to the API (plus Privy and the Base RPC on the web).
  The engines ask the API for their work and post their decisions back, using a shared engine token. Only the API
  reads and writes Postgres.
- **Who proves who they are:** the app sends a device ID (Demo) and, when logged in, a Privy token the API checks.
  Engines send `ENGINE_TOKEN`. Admin actions use an admin token. All tokens live in the root-only `/opt/osprey/.env`.
- **Calls out:** the API calls Coinbase (prices), Alpaca (stocks), Privy (its public keys). The six crypto engines
  call Coinbase directly for their own price data (warm-up candles and a live feed); engine-stocks gets its bars from
  the API. The web app calls Privy and the Base RPC directly. No private subnet or NAT gateway in dev; prod will need one for its private services
  (`infra/README.md`, "Network and the NAT gateway").
- **Step-by-step flows** for each feature (a trade, a stock order, login, a signal) are in
  [architecture.md](architecture.md), "More detail".

## 5. Things to watch

- **Testnet and paper only, with one exception.** Every money service above runs on pretend money today (Base
  Sepolia, Alpaca paper, the pretend bank), except the owner's own live Alpaca stock account (owner only, capped;
  `deploy/devbox/README.md`, "Real money (owner only)"). Switching anything else to real money needs the owner's OK.
- **Free tiers.** Coinbase, Alpaca data, the public Base RPC and the Cloudflare quick tunnel are free and have rate
  limits. A paid RPC provider and a fixed domain are planned before real customers.
- **Tunnel address changes** every time it starts, so it must be re-added to Privy's allowed domains and Alpaca's
  redirect list each time (`deploy/devbox/README.md`).
