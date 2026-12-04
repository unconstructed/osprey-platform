# How Osprey fits together

The system in layers: what people use, where it runs, our services, the data, the outside services we call, and
the blockchain.

- **Last checked:** 2026-12-04, against this repo's code and the lab's plan (`unconstructed/osprey`,
  `docs/app/technical.md` and `repos.md`, commit `a407f7b`). The plan has the full design; if they disagree, the
  plan wins and this page gets fixed.
- **Agents keep it current** (CLAUDE.md, rule 6). See [Keeping this page current](#keeping-this-page-current).

## The layers

```mermaid
flowchart TB
  subgraph L1["1. Application: what people use"]
    direction TB
    mobile["Mobile app<br/>iOS and Android"]
    web["Web app<br/>same code"]
    local[("Phone storage<br/>Demo portfolio")]
    admin["Admin dashboard<br/>for you"]
  end

  subgraph L2["2. Hosting: where it runs"]
    direction TB
    testing["Testing today<br/>Expo Go, from your build server"]
    stores["App Store and Google Play<br/>built with Expo EAS"]
    webhost["Web hosting"]
    door["Front door<br/>domain, HTTPS, firewall"]
    servers["Servers<br/>run our services"]
  end

  subgraph L3["3. Our services"]
    direction TB
    api["App API<br/>the app's only way in"]
    account["Account services<br/>Permissions, Ramps,<br/>Notifications"]
    deciders["Deciders<br/>Nautilus engine: strategies<br/>Rules: customer rules, Hold this mix"]
    trading["Trading<br/>Trade router, Risk engine,<br/>Chain watcher"]
  end

  subgraph L4["4. Data"]
    direction TB
    pg[("Postgres<br/>the database")]
    redis[("Redis<br/>signals, live prices")]
    queue[("Trade queue")]
    secrets[("Secret store<br/>keys")]
    archive[("Locked archive<br/>ledger copies")]
  end

  subgraph L5["5. Outside services"]
    direction TB
    privy["Privy<br/>login, wallets"]
    prices["Coinbase<br/>prices"]
    rpc["RPC provider<br/>blockchain access"]
    zerox["0x<br/>swap routes"]
    ramps["Coinbase Onramp,<br/>MoonPay: cash in, out"]
    push["Expo push<br/>notifications"]
  end

  subgraph L6["6. Blockchain"]
    direction TB
    base[("Base<br/>customer wallets and coins")]
  end

  L1 -->|"runs on"| L2
  L2 -.->|"front door passes requests in"| L3
  L3 -.->|"read and write"| L4
  L3 -.->|"API calls"| L5
  L1 -->|"today: login, prices, balances"| L5
  L5 -->|"wallets, swaps, balances"| L6

  classDef built fill:#d8f3dc,stroke:#2d6a4f,color:#111
  classDef partial fill:#fff3c4,stroke:#b7791f,color:#111
  classDef planned fill:#f4f4f4,stroke:#888,stroke-dasharray:5 4,color:#333
  class mobile,web,local,testing,prices,rpc,base built
  class servers,pg,redis,queue,secrets,privy partial
  class admin,stores,webhost,door,api,account,deciders,trading,archive,zerox,ramps,push planned
```

**Green:** built and working. **Yellow:** partly built, or set up but not used yet. **Grey dashed:** planned.
**Solid arrow:** happens today. **Dotted arrow:** planned.

| Layer | What's in it | Today |
|---|---|---|
| **1. Application** | The Osprey app: one Expo codebase for iOS, Android and web. An admin dashboard later | Built: Demo trading, live prices, web login |
| **2. Hosting** | App stores, web hosting, our servers, and the front door to them (domain, HTTPS, firewall) | Testing only: Expo Go on your phone, served from your build server |
| **3. Our services** | App API, Permissions, Ramps, Notifications, Nautilus engine, Rules, Trade router, Risk engine, Chain watcher | None built yet |
| **4. Data** | Postgres, Redis, trade queue, secret store, locked archive | Demo data is saved on the phone. The AWS dev pieces are set up, but nothing uses them |
| **5. Outside services** | Privy, Coinbase prices, the RPC provider, 0x, Coinbase Onramp and MoonPay, Expo push | Privy (web login), Coinbase prices, the free public RPC |
| **6. Blockchain** | Base | Sepolia testnet only |

## Where each layer runs

| Layer | AWS (the lab's plan) | Simpler option (not decided) |
|---|---|---|
| 2. Hosting | ECS Fargate, a load balancer and firewall (WAF) | One server running Docker, with a simple front door (to choose) |
| 3. Our services | Containers on ECS | Containers on that server |
| 4. Data | RDS (Postgres), ElastiCache (Redis), SQS (queue), Secrets Manager and KMS, S3 with Object Lock | Supabase (Postgres, with the queue inside it), Redis (Valkey) on the server, a locked-down `.env`, storage with a write-once lock |
| 1, 5 and 6 | The same either way: the app ships through the app stores (Expo EAS), and the outside services and Base don't change | |

Before real money, the auto-trading key needs a safer home than a `.env` file.

## Three rules everything follows

1. **We never hold customer money.** Each customer owns their wallet, inside Privy. Our servers can only make the
   swaps a customer's auto-trading permission allows, and can never send money out of a wallet.
2. **The chef decides, the waiter serves.** Nautilus decides *what* to trade, once per strategy, on its own pretend
   account. The trade router turns that one decision into one right-sized trade per customer. Nautilus never
   touches a customer's wallet.
3. **The app never touches the database.** It talks only to the App API, which checks the Privy login token and
   returns only that customer's rows (Postgres Row-Level Security).

<details>
<summary><b>More detail: step-by-step flows, and who reads and writes what</b></summary>

### Flows, step by step

#### A Demo trade (built)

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

#### Log in and see the wallet (built on web; the server part is planned)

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

#### Turn on Auto-trade (planned)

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

#### A strategy trade (planned): the main money path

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

#### Hold this mix and customer rules (planned)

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
  Note over TR: From here it follows the strategy trade path above: risk checks, 0x quote, Auto or Approve.
```

*Open in the plan:* whether the daily mix check runs in the rules service or in the trade router.

#### Cash in and cash out (planned)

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

#### A strategy from the lab to production (planned)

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

### Who reads and writes what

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

</details>

## Keeping this page current

Update this page **in the same commit** as any change that:

- adds, removes or renames a service, data store or outside service;
- changes who reads or writes a store, or what it holds;
- adds a flow, or changes a flow's steps;
- moves a piece from planned to built (turn its box green, make its arrow solid, update the Today column);
- changes where a layer runs.

Then update **Last checked** at the top. If the lab's `technical.md` changes the design, update this page to match
and say which lab commit it follows. Check that the diagrams still draw (GitHub shows an error box in place of a
broken one).

Keep the layer diagram at this level: one box per service or group. Step-by-step detail goes in the collapsed
section.
