# Outside services and tools: what we use, how, and why

Every company, service and major open-source tool Osprey depends on, across both repos: this one
(`osprey-platform`, the app and its backend) and the lab (`unconstructed/osprey`, data, backtests and strategy
approval). For how the pieces connect, see [architecture.md](architecture.md); this page is the list of who we
rely on.

- **Last checked:** 2026-12-16, against `osprey-platform` with the owner's real-money stock account and real money for crypto (the owner only; built, not set up on the box yet, so nothing has been sent to Base mainnet, Privy's server API or 0x), and the lab at `d23ecad`.
- **Kept current by** the `system-architect` agent (`.claude/agents/system-architect.md`) and by anyone who adds,
  drops or changes an outside service (CLAUDE.md, rule 6).
- **No secrets here.** Where a service needs a key, this page says where the key lives, never its value.
- **Status:** **Built** means the code calls it today. **Set up** means it exists but nothing uses it yet.
  **Planned** means it is in the plan and not built.

## 1. Services the app and backend talk to (osprey-platform)

| Service | Status | What it does for us | How we use it | Why this one | Key or account, and where it lives |
|---|---|---|---|---|---|
| **Privy** | Built (web login and wallets); server API, signer and policy built for the owner's real-money crypto, not set up yet | Sign-up and login (email; Google, Apple and Microsoft once switched on) and a crypto wallet for each customer, without us ever holding a customer's private key; for the owner's real money, the only way Osprey's key can sign, and the policy that limits it | **Login:** the app signs people in with Privy's React SDK (`@privy-io/react-auth`): an email code, or Google, Apple or Microsoft, whose buttons show only once they are switched on in Privy's dashboard (steps: `deploy/devbox/README.md`, Sign-in buttons). Privy makes an embedded wallet. Every API request then carries Privy's login token; the API checks it with Privy's public keys (fetched from `auth.privy.io`, kept an hour). **Server API (`api.privy.io`), the owner's crypto only:** the API reads the owner's wallet, Osprey's key on it and Osprey's policy when the owner turns crypto on, every hour while it is on (the health check: anything wrong turns crypto off) and in the check command; it uses the App Secret (Basic auth). Its one write: the swap worker sends each of the owner's swaps (`/v1/wallets/{id}/rpc`, eth_sendTransaction on chain 8453, value 0), each request signed with Osprey's own authorization key, osprey-signer (P-256), with a nonce Osprey sets and an idempotency key, so a retry is answered, not sent again (`realcrypto/privy.py`, the only reader of that key). Any answer after a try that may have gone through is treated as "maybe sent", and each mined swap is read back from Base: its nonce, sender and data must be the ones Osprey signed, or crypto turns off. **Signer and policy:** osprey-signer is added to the owner's wallet as a signer with exactly Osprey's policy, by the app (`addSigners` when the owner turns crypto on in REAL MONEY mode, `removeSigners` when turned off). The policy (`realcrypto/policy.py`, made once by `deploy/devbox/privy-policy.sh` with the App Secret only) allows only exact approvals to 0x's AllowanceHolder and its exec call, value 0, chain 8453, within per-call limits per token above Osprey's caps; everything else is denied. The 24-hour limits per token are Osprey's own (it keeps what it approved in 24 hours under 95% of them): Privy's 24-hour sums work only on transactions it signs without sending, and refused the first policy for that (2026-12-20). Its owner is a second key, osprey-policy-owner, so nothing on the box can change it. **The owner's own key:** USDC sends out on Base mainnet and Export key happen in Privy's own window, approved by the owner; Osprey never sees that key. Later for everyone: a signer and policy per customer | Easiest safe wallet: keys stay with Privy, customers never see a seed phrase, and a policy enforced by Privy limits what our own server may sign, even after a bug or a break-in | Public: the App ID in `apps/mobile/src/config.ts` and `PRIVY_APP_ID`, and the key IDs `PRIVY_AUTH_KEY_ID`, `PRIVY_POLICY_OWNER_ID` and `PRIVY_POLICY_ID`. Secret, in `/opt/osprey/.env` on the dev box only (root only, asked on screen by the install, never shown or logged; only the API reads them): the App Secret (`PRIVY_APP_SECRET`) and osprey-signer's private key (`PRIVY_AUTH_KEY`). The osprey-policy-owner private key stays offline with the owner, never on the box. Free plan. *Not checked from here:* whether signers and policies are free; the owner checks privy.io/pricing and decides before go-live if they cost money |
| **Coinbase (public data)** | Built | Live crypto prices and the list of coins | Every 15 seconds the API makes one call (paged, 250 products a page) to Coinbase Advanced Trade's public product list, `api.coinbase.com/api/v3/brokerage/market/products` (no key): every online `<COIN>-USD` spot market, its name and its last price. That list is every coin the API prices (GET /api/coins); if the call fails the last list stays, and at start the 12 featured coins of `packages/shared/coins.json` stand in. It also gives the real-money price check its Coinbase price for every Base coin. 5-minute candles come from `api.exchange.coinbase.com`, only for coins in use (the featured coins, and any listed coin a rule asks for, backfilled by the next 5-minute job, never during the rule's run; a coin no longer listed is dropped), every 5 minutes, plus price history for the app's charts. The six crypto engines also call Coinbase themselves: past candles over REST to warm up at start, and a live feed through NautilusTrader's Coinbase data client. engine-stocks never calls Coinbase | Free, no key, reliable, and the closest big exchange to prices on Base | None |
| **Alpaca** | Built (paper; live for the owner and invited customers) | Stock trading and stock market data | Osprey's own **paper** account's key reads the prices; no order goes to that account while `PRETEND_MONEY` is off (the default). Market data (quotes, bars, market hours, the list of stocks) comes from `data.alpaca.markets`: the free IEX feed, and daily bars from SIP. Customers connect their own account by Alpaca's sign-in (their real-money one, or, from their Osprey paper account, their paper one; OAuth at `app.alpaca.markets` and `api.alpaca.markets`). The owner's own **live** account (real money, capped at 100 USD a trade and 500 USD in stocks; CLAUDE.md rule 3) trades at `api.alpaca.markets`, only through a separate live broker made from the owner's live key, behind the allowlist and a switch. Invited customers (`REAL_MONEY_INVITED_DIDS`: a list of Privy users, or `all`) connect their own **live** account with the same sign-in (`env=live`; a paper account is refused) and trade it within the same caps or their own lower ones; each customer's live broker is made from their own token and used only for their own orders. Alpaca must approve the OAuth app for live accounts before this works. Until the sign-in app connects, the owner's Osprey paper account can trade the owner's own Alpaca paper account with the owner's paper key (`OWNER_PAPER_KEY_ID`; owner, 2026-12-24) | A broker made for apps, with free paper accounts and free data; the owner chose "Alpaca first" (`docs/stocks-plan.md`, decision 2) | Osprey's paper key and the OAuth app's client ID and secret in the dev box's root-only `/opt/osprey/.env`. Customers' tokens in Postgres, encrypted with `BROKER_TOKEN_KEY`. The owner's live key (`ALPACA_LIVE_KEY_ID`, `ALPACA_LIVE_SECRET_KEY`) and paper key (`OWNER_PAPER_KEY_ID`, `OWNER_PAPER_SECRET_KEY`) also only in `/opt/osprey/.env`. Customers' live tokens in Postgres (live_broker_connections), encrypted with `BROKER_TOKEN_KEY` |
| **Base (blockchain)** | Built: mainnet, for the owner's crypto only | Where customers' real coins live | Base mainnet (chain 8453) only for the owner's real-money crypto: the owner's own wallet holds USDC (cash) and the tokens of the coins traded (cbBTC for BTC, WETH for ETH, and any of the 35 checked Base coins in `packages/shared/real-coins.json` the owner lists after the liquidity check), plus ETH for network fees; the API reads it through the RPC provider (next row) and swaps through 0x. On the owner's Crypto side the app sends USDC out on Base mainnet only through Privy's wallet, after checking it is on chain 8453 (`apps/mobile/src/lib/realSend.ts`); its balances come from the API, not the chain | Base is cheap, has native USDC and Coinbase's cbBTC, and is where the lab measures costs | Network fees are paid in ETH from the owner's own wallet (about $0.001 to $0.05 a transaction; no gas sponsorship) |
| **Base mainnet RPC provider** (Coinbase CDP Node, free tier; or Alchemy, free) | Built (real-money crypto, owner only); not set up on the box yet | Reads Base mainnet for the API | The API's read-only reader (`realcrypto/chain.py`) checks it is chain 8453, then reads balances, allowances, nonces, receipts and the wallet's logs, the coins' contracts and 0x's Settler registry. The swap worker reads it before and after each signing (and to find a transaction whose answer was lost), every 5 minutes to reconcile the wallet with Osprey's books, and every hour for the health check. It never sends a transaction (Privy does). About 40,000 calls a month expected, far under the free tiers | A provider made for apps, free with no card, so it can't bill; the public `mainnet.base.org` is free but Base says it is not for production. *Not checked from here:* whether the free tier allows 500-block log searches (`chain.LOG_SPAN`; the dry run shows it) | The endpoint URL holds the provider's key, so it is a secret: `BASE_MAINNET_RPC_URL` in `/opt/osprey/.env` only, never logged (errors are re-raised without the URL) |
| **Basescan** | Built (links only) | A block explorer | For the owner's real money, Activity and Your wallet on Base link to `basescan.org` (each swap and the wallet) | Free and standard for Base | None |
| **Cloudflare quick tunnel** | Built (testing only) | A temporary public `https://...trycloudflare.com` address for the dev box | `deploy/devbox/tunnel.sh` starts the `cloudflared` container in Docker Compose, which points the address at the API. Used to open the app on a phone; the API refuses the owner's real money (crypto, and changes to real stocks) for any request that carries Cloudflare's `Cf-*` headers or is for a host other than localhost (403 `real_money_local_only`) | Free, no account, and the dev box keeps no inbound ports open | None |
| **Cloudflare named tunnel and domain** | Built, not set up (owner, 2026-12-22) | A fixed public address on the owner's own domain, e.g. `https://app.<domain>`, for the phone, any browser, Privy login and Alpaca's sign-in (and Alpaca's review of live accounts) | The `named-tunnel` container in Docker Compose runs `cloudflared` with the tunnel's token (`CLOUDFLARE_TUNNEL_TOKEN`, secret, only in the box's `.env`); its public hostname points at `http://api:8000` in Cloudflare's dashboard. With `PUBLIC_URL` set, the install starts it and sets `ALPACA_REDIRECT_URI` to `PUBLIC_URL/api/brokers/alpaca/callback`. The owner's own real money still refuses it (Cloudflare headers, 403 `real_money_local_only`) | An address that never changes, so Privy and Alpaca are set once; no inbound ports on the box | The domain, about 10 USD a year (owner's OK, 2026-12-22); the tunnel is free |
| **Amazon Web Services (AWS, us-east-1)** | Built | Where the backend runs | One small server (EC2 `t4g.small`, the "dev box") runs everything in Docker Compose. Session Manager gets you in (no SSH). An S3 bucket holds Terraform's state. KMS, Secrets Manager (three empty slots) and an SQS trade queue are **set up but unused**. RDS (Postgres) and ElastiCache (Valkey) modules exist for prod. The box copies its database every night onto its own disk (`deploy/devbox/backup.sh`); a copy to an S3 bucket only if the owner makes one and sets `BACKUP_S3_BUCKET` (off by default, a few cents a month) | One cloud for everything; the owner chose AWS. Dev is kept to about 19 USD a month (`infra/README.md`) | The owner's AWS login and the `osprey-dev` profile. Nothing in code |
| **0x Swap API** | Built (real-money crypto, owner only); not set up on the box yet | Finds the best price for a swap on Base | For the owner's real-money crypto the API asks `api.0x.org` (Swap API v2, AllowanceHolder, chain 8453) for a quote right before each signing, the approve's too, so a bad quote stops the swap with nothing signed. Each quote's transaction is decoded and checked in full before Osprey's key signs it: to AllowanceHolder, value 0, exec only (never transferFrom), the Settler named by 0x's on-chain registry, the owner's wallet as recipient, the right tokens and amount, slippage at most `REAL_MONEY_CRYPTO_SLIPPAGE_BPS` (0.5%), and the price within `REAL_MONEY_CRYPTO_MAX_GAP_PCT` (1%) of Coinbase's (`realcrypto/zeroex.py`, `calldata.py`). In dry run it only asks for the quote. `python -m osprey_api.realcrypto.liquidity` reads each listed coin's contract on Base, compares 0x's prices with Coinbase's for $100 and $500 buys and sells, prints any 0x fee, and ends with the `REAL_MONEY_CRYPTO_COINS` line of the coins that passed. No Osprey fee. The lab already reads 0x quotes to measure costs (section 2) | One API that searches every pool on Base; AllowanceHolder means exact approvals to one fixed contract, which Osprey's Privy policy can pin; the free plan | `ZEROX_API_KEY` in `/opt/osprey/.env` (secret; never logged). Free plan. *Not checked from here:* whether 0x adds its own fee on the coins' pairs on the free plan; `liquidity` prints any fee, and if there is one the owner decides before go-live |
| **Stripe onramp and MoonPay, through Privy** | Built (owner's wallet, web only); needs switching on in Privy's dashboard (Account Funding, card and bank) | Pay by bank or card, get USDC on Base | The web app opens Privy's window (`useDepositFunds`, `lib/addMoney.ts`): USDC on Base mainnet, to the wallet the books follow. The server books it as "Received on Base" | The partner checks ID and takes the payment, so Osprey never sees a bank or card. The partner's fee comes out of the payment and shows before paying. Stripe's onramp isn't offered in New York | None: no key of ours |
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
| **Expo, React Native, React** | App | One codebase for iPhone, Android and web. EAS Build (Expo's cloud builder) is planned for the phone build. `expo-web-browser` shows Alpaca's sign-in over the app instead of leaving it |
| **viem** | App | Reads the Base blockchain |
| **FastAPI, Uvicorn, SQLAlchemy, psycopg, Pydantic, PyJWT, httpx** | App API | The web API, the database layer, checking Privy tokens, calling outside services |
| **eth-abi, eth-hash (pycryptodome)** | App API | Real-money crypto: encoding and decoding Base transactions and keccak, to check every 0x quote before signing |
| **NautilusTrader** (v2.0.0rc9) | Engines and lab | The trading engine: backtests in the lab, and the strategy engines in production, on the same code |
| **Postgres 17** | Backend | The database: accounts, trades, the ledger |
| **Valkey 8** (Redis-compatible) | Backend | Set up, unused. Planned: live prices and queues |
| **Docker Compose** | Dev box | Runs the database, the API and the seven engines on one server |
| **Terraform** | `infra/` | Builds the AWS pieces from code |
| **pnpm, uv** | Both repos | Installers for JavaScript and Python packages |
| **Optuna, MLflow, LightGBM, pandas, numpy, scikit-learn, DuckDB, Polars** | Lab | Parameter search, logging trials, prediction models, data work |
| **GitHub** | Both repos | Code, pull requests, history |

## 4. How the backend network works and talks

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
                              API, the owner's real-money crypto only: Privy's server API (api.privy.io),
                                0x (api.0x.org), the Base mainnet RPC provider
                              crypto engines: Coinbase (warm-up candles, live feed)
                              engine-stocks: nothing but the API
                              the nightly backup: S3 only if BACKUP_S3_BUCKET is set
```

- **Nothing comes in from the internet.** The server's firewall (security group) allows no inbound traffic. People
  reach the app either through an AWS Session Manager port forward or a Cloudflare tunnel, both of which the
  server opens outward.
- **The API is the only door to the data.** The app talks only to the API (plus Privy on the web).
  The engines ask the API for their work and post their decisions back, using a shared engine token. Only the API
  reads and writes Postgres.
- **Who proves who they are:** the app sends a device ID and, when logged in, a Privy token the API checks.
  Engines send `ENGINE_TOKEN`. Admin actions use an admin token. All tokens live in the root-only `/opt/osprey/.env`.
- **Calls out:** the API calls Coinbase (the coin list and prices in one call, candles of coins in use), Alpaca (stocks), Privy (its public keys); for the owner's real-money crypto only, Privy's server API, 0x and the Base mainnet RPC provider, each with short time limits (5 seconds to connect and 10 to read; Privy 10 and 20), and errors logged without the URL, headers or keys. The six crypto engines
  call Coinbase directly for their own price data (warm-up candles and a live feed); engine-stocks gets its bars from
  the API. The web app calls Privy directly. No private subnet or NAT gateway in dev; prod will need one for its private services
  (`infra/README.md`, "Network and the NAT gateway").
- **Step-by-step flows** for each feature (a trade, a stock order, login, a signal) are in
  [architecture.md](architecture.md), "More detail".

## 5. Things to watch

- **Real money in three capped places only.** The app opens on it once a person has a real-money account (owner, 2026-12-23 and 24); paper accounts are separate and
  can't reach it (owner, 2026-12-24). The three: the owner's own live Alpaca stock account and the owner's
  real-money crypto on Base mainnet (owner, 2026-12-16; `deploy/devbox/README.md`, "Real money (owner only)" and "Real
  money for crypto (owner only)"; the runbook [real-money-crypto.md](real-money-crypto.md)), and invited customers'
  own live Alpaca stock accounts (owner, 2026-12-20; `deploy/devbox/README.md`, "Real money for invited customers").
  Switching anything else to real money needs the owner's OK.
- **Free tiers.** Coinbase, Alpaca data, the public Base RPC and the Cloudflare quick tunnel are free and have rate
  limits. The owner's real-money crypto uses free plans only, with no card: 0x's free plan, a free-tier Base mainnet
  RPC provider and Privy's free plan. Not checked from here: whether 0x adds a fee on these pairs or Privy charges for
  signers and policies; if either does, the owner decides before go-live. A paid RPC provider is planned before real
  customers; the fixed domain (about 10 USD a year) was approved on 2026-12-22.
- **Quick tunnel address changes** every time it starts, so it must be re-added to Privy's allowed domains and
  Alpaca's redirect list each time (`deploy/devbox/README.md`). The named tunnel on our own domain does not.
