# How Osprey fits together

The system in layers: what people use, where it runs, our services, the data, the outside services we call, and
the blockchain.

- **Last checked:** 2026-12-14 (the stocks risk quiz, stock levels and access tiers), against this repo's code (the testnet alpha: `docs/alpha-spec.md`, `apps/mobile`,
  `services/`, `compose.yaml`, `deploy/devbox/`) and the lab's plan (`unconstructed/osprey`, `docs/app/technical.md`
  and `repos.md`, commit `a407f7b`). The plan has the full design; if they disagree, the plan wins for the real
  product, `docs/alpha-spec.md` wins for the alpha, and this page gets fixed.
- **Agents keep it current** (CLAUDE.md, rule 6). See [Keeping this page current](#keeping-this-page-current).
- **Shows the testnet alpha.** Pretend money at live prices: accounts, trades and the bank are pretend and kept by
  the App API in Postgres. Only the web wallet touches the blockchain (Base Sepolia). Demo stocks are the exception to
  "kept by the API": they run on an Alpaca paper account (Alpaca's pretend money), which keeps their cash, holdings
  and fills. Each piece is marked built, partly built or planned.

## The layers

![Osprey's layers, from the app down to the blockchain](architecture/osprey-architecture.svg)

**Visio file:** [osprey-architecture.vsdx](architecture/osprey-architecture.vsdx). Download it and open it in Visio or
Visio for the web. It has two pages: **Layers** (the picture above) and **Detailed** (below). The Visio file and
both pictures are made by [`build_diagram.py`](architecture/build_diagram.py). To change them, edit that script and
run `python3 docs/architecture/build_diagram.py`. Changes made in Visio itself are lost the next time the script runs.

| Layer | What's in it | Today |
|---|---|---|
| **1. Application** | The Osprey app: one Expo codebase for iOS, Android and web. It talks to the App API, and on the web also to Privy and Base. It keeps only a device ID and the hints switch on the device. An admin dashboard later | Built: all five tabs on the API, with pretend money; a Crypto / Stocks switch on Home, Strategies and Trade; for stocks, a short quiz sets your level, and Account shows your access (Training wheels, Standard, God mode). Login and the wallet: web only. Phone: Expo Go, no login yet |
| **2. Hosting** | App stores, web hosting, our servers, and the front door to them (domain, HTTPS, firewall) | Testing only: the AWS dev box runs everything in Docker Compose, and the API serves the web app. You reach it through a Session Manager port forward (`localhost:8000`) or a free Cloudflare quick tunnel (for a phone, or Expo Go) |
| **3. Our services** | App API, Permissions, Ramps, Notifications, Nautilus engine, Rules, Trade router, Risk engine, Chain watcher | Built: the App API (FastAPI, one process holding the trade router, risk checks, rules, the scheduler, a pretend permission, a pretend bank, the inbox, the broker plug with its Alpaca adapter for stocks, and your stock level and access: the quiz, the three tiers, God mode) and six Nautilus engines: five running stand-in strategies (one per risk level) and one for Your own mix, each also deciding for every customer on their own settings. Planned: the chain watcher, push, real ramps |
| **4. Data** | Postgres, Redis, trade queue, secret store, locked archive | Postgres: built (on the dev box; SQLite when the API runs on its own). Redis (Valkey), the SQS queue and the AWS secret slots are set up but unused |
| **5. Outside services** | Privy, Coinbase prices, Alpaca (stocks), the RPC provider, 0x, Coinbase Onramp and MoonPay, Expo push; for testing, Cloudflare's quick tunnel | Privy (web login; the API checks its tokens), Coinbase (prices and candles for the API and the engines, and each coin's price history for the app's charts), Alpaca (Osprey's paper account for Demo stocks; with Osprey's key, stock prices and bars from the free IEX feed, the market's hours and the list of stocks), the free public RPC, the Cloudflare tunnel |
| **6. Blockchain** | Base | Sepolia testnet only: test ETH and USDC in each customer's Privy wallet. Demo trades never touch it |

## The detailed drawing

[![Every part of Osprey, grouped in boxes, with labelled arrows](architecture/osprey-architecture-detailed.svg)](architecture/osprey-architecture-detailed.svg)

Page 2 of the Visio file, on one large sheet: zoom in on the part you want. Every part sits in a box with the others
it belongs with (the app's screens, the API's parts, the trade router's six steps, the Postgres tables, and so on).
Each box is a Visio group, so it moves as one piece. Arrows are coloured by kind: requests, the trade path, reads and
writes, cash in and out, and strategies from the lab. Solid means it happens today; dashed means planned. Click the
picture to open it full size.

<details>
<summary><b>More detail: step-by-step flows, and who reads and writes what</b></summary>

### Flows, step by step

#### A hand trade in Demo (built)

```mermaid
sequenceDiagram
  autonumber
  actor U as Customer
  participant A as Osprey app
  participant API as App API
  participant C as Coinbase
  participant DB as Postgres
  loop every 15 seconds
    API->>C: latest price of each coin (and 5-minute candles every 5 minutes)
    A->>API: prices
    API-->>A: prices, from the API's memory
  end
  U->>A: Buy 100 USD of BTC
  A->>API: the trade, with the device ID (and on the web, when logged in, the Privy token)
  API->>DB: first time only: a user and an account with 10,000 pretend USD
  API->>API: risk checks: kill switch, a price under 90 seconds old, the customer's own limits
  API->>DB: fill at the latest price with the 0.3 percent placeholder fee: holdings, fill, ledger entry
  API-->>A: the fill and the new account
  A-->>U: Activity shows the trade and its why
  Note over A,DB: Pretend money only. Nothing touches the blockchain.
```

#### A stock order in Demo (built)

```mermaid
sequenceDiagram
  autonumber
  actor U as Customer
  participant A as Osprey app
  participant API as App API
  participant AL as Alpaca (paper)
  participant DB as Postgres
  U->>A: Trade, Stocks: find VOO, Buy 50 USD, Review, Confirm
  A->>API: the order (symbol, buy, 50 USD)
  API->>AL: the paper account's cash and holdings, the market's hours (kept a few seconds)
  API->>API: checks: a stock we offer, kill switch, your stock access, enough stock cash (cash only, no margin), your limits (one daily limit for crypto and stocks)
  Note over API: Stock access (the risk quiz flow below). Training wheels: only the funds on Osprey's list, one trade a day in each holding (an order waiting for the open counts until it fills), at most 50% of the stock account in one (in Demo, your own shares against the shared account). Standard adds single stocks and other funds. Leveraged and inverse funds only in God mode. Sells are never locked.
  API->>DB: the stock order, saved before it is sent (its id is Alpaca's client order id: never twice)
  API->>AL: a market order in dollars for the day (waits for the open if the market is closed)
  AL-->>API: accepted, or filled
  API->>DB: Activity: "Sent", then "Bought" when Alpaca says it filled
  loop every minute (and when the app lists orders)
    API->>AL: each open order, by our id
    API->>DB: fills and refusals into Activity; an inbox message for an order that waited for the open
  end
  A->>API: stock account
  API->>AL: cash, holdings
  API-->>A: Alpaca's figures (the broker's record wins). Home adds them to the crypto total
```

Demo stocks use **Osprey's own paper account**, shared by every Demo user who hasn't connected their own (next flow). Its
cash is separate from crypto Demo cash; nothing moves between them. The key is read from the environment
(`ALPACA_API_KEY_ID`, `ALPACA_API_SECRET_KEY`, in the dev box's root-only `.env`) and never reaches the app. Without it, the
`/api/stocks` endpoints answer "stocks aren't switched on" and the app hides the totals' stock part. The quiz, level
and God mode endpoints (the risk quiz flow below) work without it: they describe the customer, not the broker. An order
the checks refuse never reaches Alpaca and is not in Activity.

#### Connect your own Alpaca paper account (built)

```mermaid
sequenceDiagram
  autonumber
  actor U as Customer
  participant A as Osprey app
  participant API as App API
  participant AL as Alpaca
  participant DB as Postgres
  U->>A: Account, Stock broker, Connect with Alpaca
  A->>API: start
  API->>DB: a sign-in with a random state (15 minutes)
  API-->>A: Alpaca's sign-in address (paper accounts only)
  A->>AL: opens Alpaca's own page; the customer signs in and picks a paper account
  AL->>API: back to the registered redirect address (/api/brokers/alpaca/callback) with a code and the state
  API->>AL: code + client secret for a token (api.alpaca.markets/oauth/token)
  API->>AL: the token reads the paper account (it must work)
  API->>DB: the token, encrypted with BROKER_TOKEN_KEY; Activity: connected
  Note over A,AL: From now on this customer's stock orders, cash and holdings use their own paper account. Prices still come from Osprey's key (one feed). Disconnect deletes the token.
```

The redirect address must be registered with Alpaca. On the dev box it is `http://localhost:8000/...` (the port
forward); a phone through the quick tunnel needs that tunnel's address registered each time
(`deploy/devbox/README.md`).

#### The risk quiz, your stock level and God mode (built)

```mermaid
sequenceDiagram
  autonumber
  actor U as Customer
  participant A as Osprey app
  participant API as App API
  participant DB as Postgres
  U->>A: Strategies, Stocks: Take the 2-minute quiz (six questions)
  A->>API: the answers
  API->>API: score them (placeholder): a level from Cash-first to Explorer, and why in one sentence
  API->>DB: stock_profiles: the answers, the suggestion and your stock level. Activity: "Stock level: Steady"
  API-->>A: your level and access
  A-->>U: We suggest Steady (Training wheels: funds on Osprey's list only)
  U->>A: Account, Stock risk level: pick another level (any of the five, once the quiz is taken)
  A->>API: the level
  API->>DB: the new level. Activity: "Stock level: Bold"
  U->>A: Unlock God mode: types "I understand" (Face ID or fingerprint on the phone)
  A->>API: what was typed (checked again on the server)
  API->>DB: when it was asked for. Activity: "God mode asked for"
  Note over API,DB: God mode is on 24 hours later, worked out on each read (no job). Cancel while it waits, or turn it off at once.
  Note over A,DB: Every stock order checks the access (the stock order flow above). Crypto has no customer level (stocks plan, decision 18).
```

Access comes from the level: no quiz yet, Cash-first and Steady are **Training wheels**; Balanced, Bold and Explorer
are **Standard**; **God mode** overrides both once it is on. The levels reuse the crypto strategies' names, so there
is one scale. The questions, scoring, caps and fund lists are placeholders for the owner's OK
(`docs/stocks-plan.md` section 4). Reset Demo leaves the stock level alone: it is the person's, not the account's.

#### Log in and see the wallet (built on the web; the phone needs the development build)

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
  loop every 30 seconds
    A->>R: test ETH balance, test USDC balance
    R-->>A: balances
  end
  A->>API: every request now carries the Privy token
  API->>P: Privy's public keys (kept for an hour)
  API->>API: check the token against them
  API->>DB: find or create the user (Privy ID, email), with its own pretend account
  U->>A: Send test USDC
  A->>P: sign and send it, once the customer approves in Privy's window
  P->>R: the transfer, on Base Sepolia
```

#### A strategy signal (built, pretend money)

```mermaid
sequenceDiagram
  autonumber
  participant C as Coinbase
  participant N as Nautilus engine
  participant API as App API and trade router
  participant DB as Postgres
  actor U as Customer
  C->>N: 5-minute candles (history over REST at start, then the live WebSocket)
  N->>N: the placeholder strategy decides, with its default settings, and trades its own pretend model account
  N->>API: signal, with the engine token: ID, strategy, coin, target share, reason, price, expiry
  API->>DB: save the signal, and ignore a repeat ID
  API->>DB: who subscribes on default settings, and in which mode?
  loop each subscription
    API->>API: size the sleeve to the target share (nothing under 1 USD)
    API->>API: risk checks: platform, strategy and level, customer, permission (Auto only), then the fee budget. Any error blocks
    alt Auto-trade
      API->>DB: fill at the latest Coinbase price, with a ledger entry and an inbox message
    else Approve each trade
      API->>DB: approval, which expires with the signal, and an inbox message
      U->>API: Approve in the app (Face ID on the phone, a confirm on the web)
      API->>API: every check again, except the permission
      API->>DB: fill, or "This suggestion expired"
    end
  end
  N->>API: every 5 minutes: the model account's value and targets (shown on the strategy card)
  Note over N,API: Customers on their own settings, and Your own mix, are decided by the engine one by one: the next flow.
  Note over API,DB: A trade the system stopped (a pause, no permission, stale prices and so on) is owed, and catches up when the cause clears.
```

#### Turn on Auto-trade (built as a pretend permission; Privy's signer and policy are planned)

```mermaid
sequenceDiagram
  autonumber
  actor U as Customer
  participant A as Osprey app
  participant API as App API
  participant DB as Postgres
  participant P as Privy
  U->>A: Turn on Auto-trade
  A-->>U: plain-English summary: swaps only, the allowed coins, optional caps, money never leaves, 90 days
  U->>A: Confirm (Face ID on the phone, a confirm on the web)
  A->>API: grant the permission
  API->>DB: permission (allowed coins, caps, expiry) and a ledger entry
  API->>API: strategy trades it had blocked catch up
  Note over API: The risk checks enforce it on every Auto trade. Revoke, Pause everything or expiry ends it. The inbox reminds 7 days before.
  Note over P: Planned for real money: the policy lives inside Privy and our signer is added to the wallet, so even a bug on our side cannot trade outside it or move money out.
```

#### Your own settings and Your own mix (built, pretend money)

The engine is the only place a strategy decides. The API keeps each customer's settings and the strategy's memory
of their position, hands them to the engine, and places the trades the engine decides.

```mermaid
sequenceDiagram
  autonumber
  actor U as Customer
  participant A as Osprey app
  participant API as App API and trade router
  participant DB as Postgres
  participant N as Nautilus engine
  U->>A: subscribe with your own settings, change them, or set up your own mix
  A->>API: save
  API->>API: check the settings (your own mix must fit a risk level), refuse anything outside them
  API->>DB: the subscription: settings, state, mode, sleeve (in cash at first)
  loop every 5 seconds
    N->>API: what is my work? (engine token, its own strategy only)
    API->>DB: active subscriptions on their own settings
    API-->>N: each one's ID, settings, state and a rev (a hash of settings and state)
  end
  N->>N: decide for each one on its own bars: once per 5-minute bar, and at once when the settings are new
  N->>API: decisions: subscription, rev, new state, and targets with a reason when they changed
  API->>API: drop a decision whose rev no longer matches, or that is over 15 minutes old
  API->>DB: save the state
  API->>API: changed targets: the trade router, as in the flow above (risk checks, then Auto fills or Approve asks)
  Note over N: The engine keeps nothing per customer, so a restart loses nothing. With no engine running, these subscriptions do not trade.
```

#### Rules and recurring buys (built, inside the API)

```mermaid
sequenceDiagram
  autonumber
  actor U as Customer
  participant A as Osprey app
  participant API as App API
  participant DB as Postgres
  U->>A: set up a rule or a recurring buy, and its mode
  A->>API: save
  API->>API: check it (any coin we trade, an amount in range), refuse anything outside it
  API->>DB: rule or recurring buy
  loop the scheduler, rules every minute, recurring buys every 30 seconds
    API->>DB: what is active, and its pool
    API->>API: rules: is the condition met, on the API's own 5-minute candles (and, to take profit, what the coin cost, from the fills)? Recurring buys: is one due?
    API->>API: the trade router: risk checks, then Auto fills or Approve asks
  end
  Note over API: Planned for real money: the same decisions reading each customer's coins from Base, perhaps as a separate rules service.
```

*Open in the plan:* whether the daily mix check runs in the rules service or in the trade router. In the alpha the Nautilus engine decides Your own mix (the flow above).

#### The pretend bank (built)

```mermaid
sequenceDiagram
  autonumber
  actor U as Customer
  participant A as Osprey app
  participant API as App API
  participant DB as Postgres
  U->>A: Link a bank (a made-up name and last 4 digits)
  U->>A: Add 500 USD by ACH
  A->>API: deposit
  API->>DB: transfer, pending for 20 seconds
  API->>DB: the scheduler completes it: cash added, ledger entry, inbox message
  U->>A: Cash out 200 USD
  A->>API: withdraw
  API->>DB: free cash taken out at once, and the transfer completes 20 seconds later
  Note over A,DB: Add cash with a card (pretend) is instant. Real cash in and out comes later, below.
```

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

#### A strategy trade with real swaps (planned): the main money path

The alpha already does the first steps (intake, sizing, risk checks) inside the API and fills pretend trades. With
real money the signal goes through Redis and a queue, and each trade is a swap on Base:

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

#### A strategy from the lab to production (planned)

```mermaid
flowchart LR
  research["Lab: research, backtests, validation"] --> approve{"Owner approves"}
  approve -->|"yes"| tag["Tagged commit and export<br/>exports/name/config.yaml"]
  tag --> pkg["Versioned Python package<br/>strategy code only"]
  pkg --> engine["services/engine<br/>pins the package, export and model hash,<br/>refuses to start on a mismatch"]
  pkg --> api["services/api<br/>reads names and settings, never decides"]
  today["Today: services/strategies<br/>five stand-ins (one per risk level) and your own mix,<br/>decided only by the engines (the API reads their names and settings)"]

  classDef planned fill:#f4f4f4,stroke:#888,stroke-dasharray:5 4,color:#333
  classDef built fill:#E3F1DF,stroke:#4E8A3E,color:#1E2B38
  class research,approve,tag,pkg,engine,api planned
  class today built
```

No strategy code is ever copied between the repos. Until the lab approves a strategy, the alpha runs five
placeholders from `services/strategies`; the engine's parity test already checks that Nautilus decides exactly like
calling their `decide()` directly.

### Who reads and writes what

| Store | Holds | Written by | Read by |
|---|---|---|---|
| **Device storage** (built: the phone, or the browser on the web) | `osprey.device.v1`: a device ID, made once, that names the Demo account. `osprey.hints`: whether the ⓘ hints show (Account's Hints switch). Nothing else: money, trades and settings are in Postgres. On the web, Privy's SDK keeps its own login session | App | App (sends the ID to the API as `X-Device-Id`; shows or hides the hints) |
| **Postgres** (built: Postgres 17 in Docker on the dev box; SQLite when the API runs on its own) | Users (Privy or device: limits, pause), accounts, pools and holdings, subscriptions (with each one's settings and the strategy's memory of its position), fee budgets (one per subscription that picked its own), rules and their lots, recurring buys, permissions (pretend), bank links and transfers (pretend), signals, trade intents (one per signal and pool), approvals, fills, catch-ups, the ledger (append-only), inbox, value snapshots, model accounts and their points, platform settings (kill switch, halted strategies), stock orders (each order sent to Alpaca, with Alpaca's status and fill copied back), broker connections (a customer's own Alpaca token, encrypted), sign-ins in progress, and stock profiles (the quiz's answers and suggestion, your stock level, when God mode was asked for). Planned: an audit log of signings, price history, Row-Level Security per customer | The App API only: its routes, the trade router, the scheduler, and the engine intake (the engines post signals, model-account status and each customer's decisions to the API; they never touch the database) | The App API only (for the app, the risk checks, the scheduler, the tax export, and the work list it hands the engines) |
| **API memory** (built) | Live prices (every 15 seconds) and 5-minute candles from Coinbase, refilled at start; each coin's day, week, month and year of prices for the coin page's chart, fetched when asked and kept 1 minute to 6 hours; the per-account locks; Privy's public keys, kept for an hour; from Alpaca: the stock list (12 hours), the market's hours (1 minute), stock quotes (15 seconds), stock charts (1 minute to 6 hours) and each paper account's cash and holdings (10 seconds) | The API | The API (prices for fills, checks, rules and charts) |
| **Engine memory** (built) | Each engine's model account, its strategy's state and peak value, its bars, the newest work list, and signals and decisions waiting to be sent. Nothing of a customer's is kept only here: a restart starts the model account again at 10,000 pretend USD and fetches the work list again | The engine | The engine |
| **Privy** (partly built) | The login, the wallet and its keys; later the auto-trading signer and policy | App (login, test USDC sends; later adding our signer, approvals, cash-outs); later Permissions (the policy) and the Trade router (asks it to sign swaps) | App, API (Privy's public keys, to check logins) |
| **Base blockchain** (testnet) | Each customer's coins. The truth for real balances; Demo trades never touch it | Privy (test USDC sends today; swaps later), later the ramp partners (USDC in) | App (test balances, through the public RPC); later the Trade router, Rules and Chain watcher |
| **Dev box settings** (built: `/opt/osprey/.env`, root only) | The engine and admin tokens, the database password, the public Privy App ID, dev tools on, Osprey's Alpaca paper key and its OAuth app's client ID and secret (added by hand: `deploy/devbox/README.md`), the key that encrypts customers' broker tokens (made by the install) | The box's first start and `deploy/devbox/install.sh` | Docker Compose: Postgres, the API, the engines |
| **Alpaca paper accounts** (built: Osprey's, and each connected customer's own; outside us) | Demo stocks' cash, holdings and orders: the record for stocks. Alpaca's pretend money | The API (orders, with Osprey's key or the customer's token) | The API (cash, holdings, order status), for the app |
| **Redis** (Valkey runs on the dev box; unused) | Planned: signal stream, live prices, rate limits, Nautilus cache | Planned: Nautilus engine, price feed | Planned: Trade router, Rules, Risk engine |
| **Trade queue** (SQS set up, unused) | Planned: one job per customer per signal, and failed jobs. Today the API works each signal itself, one account at a time | Planned: Trade router | Planned: Trade router workers, a person for failed jobs |
| **Secret store** (KMS and Secrets Manager set up, empty) | Planned: Privy app secret, the auto-trading key, 0x, RPC and ramp keys | The owner, by hand | API, Trade router (the only service that may use the auto-trading key) |
| **Locked archive** (planned) | Copies of the ledger and audit log that cannot be changed or deleted | Scheduled export | Investigations, taxes |

**Never stored by us:** private keys (Privy keeps them), ID documents, bank and card details (the ramp partners will
keep them; the pretend bank holds only a made-up name and last 4 digits).

</details>

## Keeping this page current

Update this page **in the same commit** as any change that:

- adds, removes or renames a service, data store or outside service;
- changes who reads or writes a store, or what it holds;
- adds a flow, or changes a flow's steps;
- moves a piece from planned to built (turn its box green, make its arrow solid, update the Today column);
- changes where a layer runs (the drawing's "Where it runs" box).

Then update **Last checked** at the top. If the lab's `technical.md` changes the design, update this page to match
and say which lab commit it follows. Check that the diagrams still draw (GitHub shows an error box in place of a
broken one).

The drawings: edit the data at the top of `docs/architecture/build_diagram.py`, run it, and commit the script with
the three files it writes (the `.vsdx` and both `.svg` previews). Fix any warning it prints before committing.

- **Layers** (page 1, `LAYERS`, `OUTSIDE`, `CHAIN`, `LINKS`): one box per service. Keep it at this level.
- **Detailed** (page 2, `GROUPS`, `FLOWS`): every part, inside the group box it belongs to, and the arrows between
  them. A new part goes in an existing group, or in a new group with its own box; never loose on the page. Mark
  each part and arrow built or planned, as on page 1.

Step-by-step detail goes in the collapsed section above.
