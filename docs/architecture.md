# How Osprey fits together

The whole system on one page: every piece, who talks to whom, and what each one reads and writes.

- **Last checked:** 2026-12-04, against this repo's code and the lab's plan (`unconstructed/osprey`,
  `docs/app/technical.md` and `repos.md`, commit `a407f7b`).
- **Detail lives in the lab's plan.** This page is the map; `technical.md` is the full design. If they disagree,
  the plan wins and this page gets fixed.
- **Agents keep it current** (CLAUDE.md, rule 6). See [Keeping this page current](#keeping-this-page-current).

**How to read the diagrams**

| Look | Means |
|---|---|
| Green box | Built and working |
| Yellow box | Partly built, or set up but not used yet |
| Grey dashed box | Planned, not built |
| Solid arrow | Happens today |
| Dotted arrow | Planned |

## 1. The whole system

### 1a. The big picture

```mermaid
flowchart TB
  user(["Customer"])
  app["Osprey app<br/>phone or web"]
  partners["Outside services<br/>Coinbase prices, RPC provider, 0x swaps,<br/>Coinbase Onramp and MoonPay, Expo push"]
  privy["Privy<br/>login, wallet, Face ID,<br/>enforces the auto-trading policy"]
  chain[("Base blockchain<br/>the customer's wallet and coins")]
  api["App API<br/>the app's only way into our servers"]
  deciders["Deciders<br/>Nautilus engine: our strategies<br/>Rules service: customer rules, Hold this mix"]
  trading["Trading<br/>Trade router, Risk engine,<br/>Permissions, Chain watcher"]
  data[("Our data<br/>Postgres, Redis, trade queue,<br/>secret store, locked archive")]
  lab["Strategy Lab repo<br/>approved strategies"]

  user --> app
  app -->|"prices, balances"| partners
  app -->|"log in, sign"| privy
  privy -->|"sends from the wallet"| chain
  app -.->|"HTTPS with the login token"| api
  api -.->|"permissions, approvals"| trading
  api -.-> data
  lab -.->|"pinned package"| deciders
  deciders -.->|"signals"| trading
  trading -.-> data
  trading -.->|"quotes, push messages"| partners
  trading -.->|"sign inside the policy"| privy

  classDef built fill:#d8f3dc,stroke:#2d6a4f,color:#111
  classDef partial fill:#fff3c4,stroke:#b7791f,color:#111
  classDef planned fill:#f4f4f4,stroke:#888,stroke-dasharray:5 4,color:#333
  class user,app,chain built
  class partners,privy,data partial
  class api,deciders,trading,lab planned
```

### 1b. The app side

```mermaid
flowchart TB
  app["Osprey app"]
  local[("Demo portfolio<br/>saved on the device")]
  prices["Coinbase Exchange<br/>free public prices"]
  privy["Privy<br/>login and wallet"]
  rpc["RPC provider"]
  chain[("Base blockchain")]
  api["App API<br/>checks the Privy token"]
  pg[("Postgres<br/>only this customer's rows")]
  perms["Permissions<br/>grant, renew, revoke auto-trading"]
  rampsvc["Ramps service"]
  rampco["Coinbase Onramp and MoonPay<br/>cash in and out, ID checks"]
  admin["Admin dashboard<br/>halt, revoke, kill switch"]

  app -->|"Demo trades"| local
  app -->|"prices every 20 s"| prices
  app -->|"log in, sign approvals"| privy
  app -->|"read balances"| rpc
  rpc --> chain
  app -.->|"HTTPS with the Privy token"| api
  api -.->|"check the token"| privy
  api -.->|"read and write"| pg
  api -.-> perms
  perms -.->|"add or remove our signer and its policy"| privy
  api -.-> rampsvc
  rampsvc -.->|"sessions, webhooks"| rampco
  rampco -.->|"USDC in and out"| chain
  rampsvc -.->|"cash-in and cash-out records"| pg
  admin -.-> api

  classDef built fill:#d8f3dc,stroke:#2d6a4f,color:#111
  classDef partial fill:#fff3c4,stroke:#b7791f,color:#111
  classDef planned fill:#f4f4f4,stroke:#888,stroke-dasharray:5 4,color:#333
  class app,local,prices,rpc,chain built
  class privy,pg partial
  class api,perms,rampsvc,rampco,admin planned
```

### 1c. The trading side: the money path

```mermaid
flowchart TB
  prices["Coinbase Exchange<br/>live prices"]
  lab["Strategy Lab<br/>pinned strategy package"]
  engine["Nautilus engine: the chef<br/>one node per strategy,<br/>trades a paper model account"]
  rules["Rules service<br/>customer rules, Hold this mix"]
  redis[("Redis<br/>signal stream, live prices")]
  router["Trade router: the waiter<br/>skips repeats, finds subscribers"]
  queue[("Trade queue<br/>one job per customer,<br/>failed jobs kept for review")]
  workers["Trade router workers<br/>size each customer's trade"]
  risk["Risk engine<br/>4 layers, fails closed"]
  vault[("Secret store<br/>auto-trading key")]
  zerox["0x Swap API<br/>quote with price protection"]
  notify["Notifications<br/>push through Expo"]
  app["Customer's app"]
  privy["Privy<br/>checks the policy, signs"]
  chain[("Base blockchain")]
  watcher["Chain watcher<br/>confirms, reconciles"]
  pg[("Postgres<br/>signals, approvals, trades, ledger")]
  archive[("Locked archive")]

  prices -.-> engine
  lab -.->|"strategy code"| engine
  lab -.->|"same decision code"| rules
  engine -.->|"signal"| redis
  redis -.-> router
  rules -.->|"signal"| router
  router -.-> queue
  queue -.-> workers
  workers -.->|"check"| risk
  workers -.->|"quote"| zerox
  vault -.->|"key, router only"| workers
  workers -.->|"Auto: sign"| privy
  workers -.->|"Approve: ask"| notify
  notify -.->|"push"| app
  app -.->|"Face ID: sign"| privy
  privy -.->|"send the swap, gas paid by us"| chain
  chain -.->|"confirmations, balances"| watcher
  watcher -.->|"trade confirmed, ledger entry"| pg
  router -.->|"save the signal"| pg
  pg -.->|"regular exports"| archive

  classDef built fill:#d8f3dc,stroke:#2d6a4f,color:#111
  classDef partial fill:#fff3c4,stroke:#b7791f,color:#111
  classDef planned fill:#f4f4f4,stroke:#888,stroke-dasharray:5 4,color:#333
  class prices,app,chain built
  class redis,queue,vault,pg,privy partial
  class lab,engine,rules,router,workers,risk,zerox,notify,watcher,archive planned
```

**The three rules everything follows**

1. **We never hold customer money.** Each customer owns their wallet, inside Privy. Our servers can only make the
   swaps a customer's auto-trading permission allows, and can never send money out of a wallet.
2. **The chef decides, the waiter serves.** Nautilus decides *what* to trade, once per strategy, on its own pretend
   account. The trade router turns that one decision into one right-sized trade per customer. Nautilus never
   touches a customer's wallet.
3. **The app never touches the database.** It talks only to the App API, which checks the Privy login token and
   returns only that customer's rows (Postgres Row-Level Security).

## 2. What exists today

| Piece | Status | Where |
|---|---|---|
| Osprey app: Home, Trade, Activity and Account screens | Built | `apps/mobile` |
| **Demo:** 10,000 USD of pretend money, 12 coins at live prices, 0.3% placeholder fee | Built | `src/state/demo.tsx`, `src/lib/paper.ts` |
| Live prices and charts from Coinbase's free public feed, refreshed every 20 seconds | Built | `src/lib/coinbase.ts`, `src/state/prices.tsx` |
| **Live:** Privy email login and a Base Sepolia wallet, test ETH and test USDC balances | Built on **web** only. The phone waits for the development build | `src/wallet/`, `src/lib/chain.ts` |
| Sample strategy signal, strategies and guardrails | Placeholder data | `src/mock.ts` |
| Shared types: coin list, signal format | Built | `packages/shared` |
| AWS dev: one server running Postgres and Valkey (Redis), a trade queue and failed-trade queue, a key and two secret slots, a network | Set up, **nothing uses it yet** (about 19 USD a month) | `infra/` |
| Everything under "Our servers" | Planned | `services/` (not created yet) |
| Hold this mix screen (step 3), placeholder signal feed (step 4) | Next | CLAUDE.md, "First version" |

## 3. The flows, step by step

### 3a. A Demo trade (built)

```mermaid
sequenceDiagram
  autonumber
  actor U as Customer
  participant A as Osprey app
  participant C as Coinbase prices
  participant S as Phone storage
  loop every 20 seconds
    A->>C: latest price and 24 hour change for each coin
    C-->>A: prices
  end
  U->>A: Buy 100 USD of BTC
  A->>A: fill at the live price, take the 0.3 percent placeholder fee
  A->>S: save cash, holdings and the trade
  A-->>U: Activity shows the trade
  Note over A,S: Pretend money only. Nothing leaves the phone except the price requests.
```

### 3b. Log in and see the wallet (built on web; the server part is planned)

```mermaid
sequenceDiagram
  autonumber
  actor U as Customer
  participant A as Osprey app
  participant P as Privy
  participant R as Base RPC
  participant API as App API
  participant DB as Postgres
  U->>A: Log in with email
  A->>P: send a code, check the code
  P-->>A: logged in, plus the wallet address (made on first login)
  A->>R: test ETH balance, test USDC balance
  R-->>A: balances
  Note over A,DB: Planned from here
  A->>API: hello, with the Privy token
  API->>P: is this token real?
  API->>DB: find or create the user (Privy ID, wallet address)
```

### 3c. Turn on Auto-trade (planned)

```mermaid
sequenceDiagram
  autonumber
  actor U as Customer
  participant A as Osprey app
  participant API as App API and Permissions
  participant P as Privy
  participant DB as Postgres
  U->>A: Turn on Auto-trade for a strategy, a rule or a mix
  A->>API: what would the permission allow?
  API->>P: make this customer's policy from their risk level and limits
  API-->>A: plain-English summary: swaps only, allowed coins, amount caps, 90 days
  U->>A: Confirm with Face ID
  A->>P: add Osprey's signer to my wallet, limited by this policy
  P-->>A: done
  A->>API: record it
  API->>DB: permission: policy ID, version, expiry
  Note over P: The policy is enforced inside Privy. Even a bug on our side cannot trade outside it or move money out.
  U->>A: Later: turn it off, Pause everything, or Revoke
  A->>P: remove the signer, effective at once
```

### 3d. A strategy trade (planned): the main money path

```mermaid
sequenceDiagram
  autonumber
  participant N as Nautilus node
  participant RS as Redis
  participant TR as Trade router
  participant DB as Postgres
  participant Q as Trade queue
  participant RK as Risk engine
  participant X as 0x
  participant P as Privy
  participant B as Base
  participant W as Chain watcher
  actor U as Customer
  N->>N: new price, the strategy decides: hold 25 percent BTC
  N->>RS: signal: ID, strategy, coin, target, reason, price, expiry
  RS->>TR: signal
  TR->>DB: save the signal, skip it if this ID was seen before
  TR->>DB: who subscribes, and in which mode?
  TR->>Q: one job per subscriber
  Q->>TR: a worker takes a job
  TR->>B: read the customer's coins (through the RPC provider)
  TR->>TR: size the trade from their allocation and limits
  TR->>RK: platform, strategy, customer and wallet checks
  RK-->>TR: OK, or refuse (any error refuses)
  TR->>X: quote, with a minimum-received amount
  TR->>DB: trade row, unique per signal and customer, so it can never run twice
  alt Auto-trade
    TR->>P: sign this swap with our key
    P->>P: check it against the customer's policy
    P->>B: send the swap, gas paid by us
  else Approve each trade
    TR->>DB: pending approval, expires with the signal
    TR->>U: push: BTC dropped 6 percent today, approve?
    U->>P: Face ID in the app, signed on the phone
    P->>B: send the swap
  end
  W->>B: watch until confirmed
  W->>DB: trade confirmed, ledger entry with the transaction hash
  W->>U: push: bought 120 USD of BTC
  Note over TR,Q: Late signal, or the price moved too far: dropped. A job that fails 5 times goes to the failed-trade queue for a person to review.
```

### 3e. Hold this mix and customer rules (planned)

```mermaid
sequenceDiagram
  autonumber
  actor U as Customer
  participant A as Osprey app
  participant API as App API
  participant DB as Postgres
  participant RU as Rules service
  participant B as Base
  participant TR as Trade router
  U->>A: pick a mix (or a rule), drift band and mode
  A->>API: save
  API->>API: check against the risk level's limits, refuse anything outside
  API->>DB: new version of the mix or rule record
  loop once a day for mixes, on each new price for rules
    RU->>DB: active mixes and rules
    RU->>B: each customer's coins (through the RPC provider)
    RU->>RU: decide, using the lab's own decision code and live prices from Redis
    RU->>TR: signal, in the same format as a strategy signal
  end
  Note over TR: From here it follows the strategy trade path (3d): risk checks, 0x quote, Auto or Approve.
```

*Open in the plan:* whether the daily mix check runs in the rules service or in the trade router.

### 3f. Cash in and cash out (planned)

```mermaid
sequenceDiagram
  autonumber
  actor U as Customer
  participant A as Osprey app
  participant API as App API and Ramps service
  participant CB as Coinbase Onramp or MoonPay
  participant B as Base
  participant DB as Postgres
  U->>A: Add cash
  A->>API: start cash-in
  API->>CB: one-time session for this customer
  CB-->>A: the partner's payment screen
  U->>CB: pay with Apple Pay, card or bank, ID check if needed
  CB->>B: send USDC to the customer's wallet
  CB->>API: webhook: done
  API->>DB: cash-in entry in the ledger
  U->>A: Cash out
  A->>API: start cash-out
  API->>CB: session and deposit address
  U->>A: confirm with Face ID
  A->>B: send USDC to the partner, signed by Privy on the phone
  CB->>U: money to the bank account
  CB->>API: webhook: done
  API->>DB: cash-out entry in the ledger
  Note over A,B: Cash-out is always the customer's own Face ID send, never an auto-trade.
```

### 3g. A strategy from the lab to production (planned)

```mermaid
flowchart LR
  research["Lab: research, backtests, validation"] --> approve{"Owner approves"}
  approve -->|"yes"| tag["Tagged commit and export<br/>exports/name/config.yaml"]
  tag --> pkg["Versioned Python package<br/>strategy code only"]
  pkg --> engine["services/engine<br/>pins the package, export and model hash,<br/>refuses to start on a mismatch"]
  pkg --> rules["services/rules<br/>imports the same decision code"]
  engine -.-|"decision-parity test keeps them the same"| rules

  classDef planned fill:#f4f4f4,stroke:#888,stroke-dasharray:5 4,color:#333
  class research,approve,tag,pkg,engine,rules planned
```

No strategy code is ever copied between the repos.

## 4. Who reads and writes what

| Store | Holds | Written by | Read by |
|---|---|---|---|
| **Phone storage** (built) | Demo cash, holdings and trades (`osprey.demo.v1`) | App | App |
| **Privy** (partly built) | The login, the wallet and its keys, the auto-trading signer and policy | App (login, approvals), Permissions | App, API (checks tokens), Trade router (signs) |
| **Base blockchain** (testnet) | Each customer's coins. The truth for balances | Privy (swaps, sends), ramp partners (USDC in) | App, Trade router, Rules, Chain watcher, through the RPC provider |
| **Postgres** (set up, unused) | Users, settings, rules and mixes (versioned), subscriptions, permissions, signals, approvals, trades, ledger (append-only), audit log, price history | API, Permissions, Trade router, Chain watcher, Ramps | API (for the app), Trade router, Risk engine, Rules, Admin |
| **Redis** (set up, unused) | Signal stream, live prices, rate limits, Nautilus cache | Nautilus engine, price feed | Trade router, Rules, Risk engine |
| **Trade queue** (set up, unused) | One job per customer per signal, and failed jobs | Trade router | Trade router workers, a person for failed jobs |
| **Secret store** (set up, unused) | Privy app secret, the auto-trading key, 0x, RPC and ramp keys | The owner, by hand | API, Trade router (the only service that may use the auto-trading key) |
| **Locked archive** (planned) | Copies of the ledger and audit log that cannot be changed or deleted | Scheduled export | Investigations, taxes |

**Never stored by us:** private keys (Privy keeps them), ID documents, bank and card details (the ramp partners keep
them).

## 5. Outside services

| Service | What we use it for | Called by | Status |
|---|---|---|---|
| **Privy** | Login, wallets, Face ID passkey, the auto-trading signer and policy, gas sponsorship | App now; API, Permissions, Trade router later | Web login works. Phone needs the development build |
| **Coinbase Exchange** (public) | Live prices and charts | App now; Nautilus later | Working |
| **RPC provider** | Reading balances, sending transactions | App now (the free public `sepolia.base.org`); a managed one such as Alchemy later | Working on testnet |
| **0x Swap API** | The best swap route, with price protection | Trade router | Planned |
| **Coinbase Onramp/Offramp, MoonPay** | Cash in and out, ID checks | Ramps service | Planned |
| **Expo** | Push notifications, phone builds (EAS) | Notifications, the build | Planned |
| **Base** | The blockchain the wallets live on | Everyone, through Privy or the RPC provider | Sepolia testnet only |

## 6. Where it runs

The boxes and arrows above do not change with the hosting choice. Only this table does.

| Piece | Lab plan today (AWS) | Simpler option under discussion (not decided) |
|---|---|---|
| App API and the other services | ECS Fargate containers | Docker containers on one server |
| Nautilus nodes | Long-running ECS services | Docker containers on the same server |
| Postgres | RDS, standby copy in a second zone | Supabase |
| Redis | ElastiCache | Valkey container on the server |
| Trade queue | SQS, plus a failed-trade queue | A queue inside Postgres or Redis |
| Secret store | Secrets Manager and KMS | A locked-down `.env` on the server. The auto-trading key needs a safer home before real money |
| Locked archive | S3 with Object Lock | Any storage with a write-once lock |
| In front of the API | Load balancer and firewall (WAF) | To choose |
| Infrastructure code | `infra/` (Terraform) | Shrinks to the server set-up |

## Keeping this page current

Update this page **in the same commit** as any change that:

- adds, removes or renames a service, data store or outside service;
- changes who reads or writes a store, or what it holds;
- adds a flow, or changes a flow's steps;
- moves a piece from planned to built (turn its box green, make its arrows solid, update section 2);
- changes the hosting.

Then update **Last checked** at the top. If the lab's `technical.md` changes the design, update this page to match
and say which lab commit it follows. Check that the diagrams still draw (GitHub shows an error box in place of a
broken one).
