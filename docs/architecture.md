# How Osprey fits together

The system in layers: what people use, where it runs, our services, the data, the outside services we call, and
the blockchain.

- **Last checked:** 2026-12-26 for real-money crypto (swaps moved from 0x to CoW Protocol, invited customers built, off); before that 2026-12-20, after real money for stocks for invited customers (their own live Alpaca accounts,
  connected with Alpaca's sign-in; built, not set up on the box yet). Before that, 2026-12-16, after real money for
  crypto (the owner only; built, not set up on the box yet, so nothing has been sent to Base mainnet). Checked against this repo's code (`docs/alpha-spec.md`, `apps/mobile`,
  `services/`, `compose.yaml`, `deploy/devbox/`) and the lab's plan (`unconstructed/osprey`, `docs/app/technical.md`
  and `repos.md`, commit `a407f7b`). If they disagree, the plan wins for the real product, `docs/alpha-spec.md` wins
  for the alpha, and this page gets fixed. Earlier checks follow the build order in `git log`.
- **Every outside service**, what it does, how and why we use it, is listed in
  [third-party-services.md](third-party-services.md).
- **Agents keep it current** (CLAUDE.md, rule 6; the `system-architect` agent checks it). See [Keeping this page current](#keeping-this-page-current).
- **Real money since 2026-12-23** (owner: "i want all this pretend shit in my app off"). The app opens on real money once
  a person has a real-money account, and on their paper account until then (owner, 2026-12-24). Real money has two sides: **Crypto** (the owner's wallet on Base; the owner only) and **Stocks** (each person's own real-money
  Alpaca account). You must log in. The pretend bank, the Base Sepolia test wallet and the developer tools are out of the
  app. On the server, a person's own book (`privy:<did>`) takes real money only (`pretend.py`): crypto changes on it are
  refused (403 `pretend_money_off`), its stock orders never go to a paper account (403 `real_money_needed`), its Activity
  and inbox leave out everything from before but real money's, and the first start after the change stops for good whatever
  still ran on pretend money there and stops following its open paper orders (nothing is sold; the rows stay). `PRETEND_MONEY=1` undoes that, for tests only.
- **The paper account** (owner, 2026-12-24): [the flow below](#open-a-paper-account-built). It is a user of its
  own, `paper:<did>`, reached only with the header X-Osprey-Book: paper and that person's Privy token.
- **The flows below named Demo, paper or pretend** run in the paper account. The real-money flows reuse the same router,
  checks, books and engines. Two parts of them are for tests only: the pretend bank (403 `no_bank_here`), and Osprey's
  shared paper account for stocks (a paper account trades stocks only in the person's own Alpaca paper account). The
  engines' model accounts are pretend records of how a strategy does, never anyone's money.
- **How paper money works.** Paper money at live prices: crypto accounts and trades are kept by the App API in Postgres
  and never touch the blockchain. Paper stocks are the exception to "kept by the API": they run on an Alpaca paper
  account (Alpaca's pretend money), which keeps their cash, holdings and fills. A stock mix keeps its own book on that
  account, worked out from its own orders' fills. The real-money
  exceptions for stocks: the owner may trade stocks with real money in the owner's own live Alpaca account, with hard
  caps (owner, 2026-12-16; [the flow below](#real-money-for-stocks-the-owner-only-built)), and so may invited customers,
  each in their own live Alpaca account connected with Alpaca's sign-in, within the same caps (owner, 2026-12-20; [the
  flow below](#real-money-for-stocks-invited-customers-built-not-set-up-yet)). Real money for
  crypto (owner, 2026-12-16) is built and not live yet: the owner's, and customers' own (built, off until
  `REAL_MONEY_CRYPTO_INVITED_DIDS` names them or says `all`). Each person has a real book (its own user "real:<did>" and
  account, starting at $0, reached only with the X-Osprey-Book: real header and that person's Privy token; the routes
  it may not use refuse that header), the crypto switch (typed REAL MONEY; the admin can only
  turn it off; off at a start without its config) and the online check that must pass before it turns on ([the flow
  below](#turn-real-money-for-crypto-on-built-not-set-up-yet)), the swap engine that every trade on the real book goes
  through, by hand or automatic ([the flow below](#a-real-money-crypto-swap-built-not-set-up-yet) and [the Auto-trade
  one](#an-auto-trade-swap-with-real-money-built-for-the-owner-not-set-up-yet)), reconciliation with the hourly health
  check ([the flow below](#reconciliation-and-the-hourly-health-check-built-not-set-up-yet)), and the app's REAL MONEY
  mode on the web ([the flow below](#the-apps-real-money-mode-built-web-only)). Each swap is an order at CoW Protocol on
  Base mainnet, signed by Osprey's key through Privy, whose policy refuses any order that doesn't pay the same wallet
  it comes from. The owner's is reached only through the port forward (`infra/PROD.md`): the API refuses it (403
  real_money_local_only) for a request that came through Cloudflare or for a host other than localhost, unless the
  owner is on the invite list too; invited customers' works from the public address. It starts in a dry run. The owner's runbook:
  [real-money-crypto.md](real-money-crypto.md). Nobody but the owner has crypto yet. Each piece is marked built, partly built or planned.

## The layers

![Osprey's layers, from the app down to the blockchain](architecture/osprey-architecture.svg)

**Visio file:** [osprey-architecture.vsdx](architecture/osprey-architecture.vsdx). Download it and open it in Visio or
Visio for the web. It has two pages: **Layers** (the picture above) and **Detailed** (below). The Visio file and
both pictures are made by [`build_diagram.py`](architecture/build_diagram.py). To change them, edit that script and
run `python3 docs/architecture/build_diagram.py`. Changes made in Visio itself are lost the next time the script runs.

| Layer | What's in it | Today |
|---|---|---|
| **1. Application** | The Osprey app: one Expo codebase for iOS, Android and web. It talks to the App API, and on the web also to Privy and Base. It keeps only a device ID and the hints switch on the device. An admin dashboard later | Built: all five tabs on the API, after login, on paper until there is a real-money account, then on real money; the owner has a Crypto / Stocks switch at the top, everyone else sees Stocks; Account is one page for both sides; anyone can open a separate paper account from Account, with both sides; for stocks, a short quiz sets your level, and Account shows your access (Training wheels, Standard, God mode); Strategies has the five Osprey stock mixes, Your own stock mix (build it, Test it first, then start it) and Your stock rules (make one: Buy the dip, Price drop, Buy at a price, Take profit or Trailing stop; Test it first, start it, then see its money, open buys, pause or delete it), and Home shows a stock mix's or a stock rule's trade to approve. Login: web only. For the owner only, on the web: the Crypto side shows the five tabs on the owner's real book, crypto on Base mainnet. A red bar on every screen says whose real money it is. Phone: Expo Go has no login yet, so it shows only the login screen |
| **2. Hosting** | App stores, web hosting, our servers, and the front door to them (domain, HTTPS, firewall) | Testing only: the AWS dev box runs everything in Docker Compose, and the API serves the web app. You reach it through a Session Manager port forward (`localhost:8000`), a free Cloudflare quick tunnel (for a phone, or Expo Go; new address at each start), or, once set up, a fixed address on the owner's own domain through a Cloudflare named tunnel (`PUBLIC_URL`, the `named-tunnel` container; `deploy/devbox/README.md`, "A fixed web address"). The owner's real money runs here too, until the prod AWS account is built before any customer, and only through the port forward (`infra/PROD.md`); invited customers' real-money stocks come through the tunnel, with their own Privy login and their own Alpaca sign-in; the box then stays on 24/7 if the owner wants automation to run while away |
| **3. Our services** | App API, Permissions, Ramps, Notifications, Nautilus engine, Rules, Trade router, Risk engine, Chain watcher | Built: the App API (FastAPI, one process holding the trade router, risk checks, rules, the scheduler, a pretend permission, a pretend bank, the inbox, the broker plug with its Alpaca adapter for stocks, your stock level and access: the quiz, the three tiers, God mode, and the stock mixes: runs, their books, rebalances and Test it first, and stock rules: each with its own money (or none, for a rule that only sells your shares), made after Test it first, paused or deleted, and its trades raised from engine-stocks' decisions, approved or auto-traded, and the real-money switch for stocks with its caps (the owner's, and each invited customer's, with their own lower caps and their own live Alpaca connection), and for the owner's real-money crypto the swap worker: one thread, one in the whole system by a Postgres advisory lock, that signs and follows the owner's swaps one at a time, and every 5 minutes reconciles the wallet with the books and every hour checks Osprey's key and policy) and seven Nautilus engines: five crypto stand-ins (one per risk level) and one for Your own mix, each also deciding for every customer on their own settings, and engine-stocks for the five Osprey stock mixes, Your own stock mix and each stock rule (live decisions once a session, on daily closes; Test it first in a backtest, for mixes and stock rules). The swap worker is the chain watcher for the owner's own swaps. Planned: the chain watcher for customers, push, real ramps |
| **4. Data** | Postgres, Redis, trade queue, secret store, locked archive | Postgres: built (on the dev box; SQLite when the API runs on its own), now with the stock mixes' tables: stock_subscriptions (stock rules too), stock_mix_orders, stock_rebalances, stock_tests (rules' tests too), stock_recurring_buys, auto_top_ups (free cash moved into a strategy on a schedule, crypto too), mix_names (the names customers give their own mixes, crypto too), and real money: real_money_switches, real_money_recurring, real_money_caps (a customer's own lower caps), live_broker_connections (an invited customer's live Alpaca token, encrypted), and for crypto (built, not set up yet) real_wallets,
real_swaps, real_sign_log. A copy every night on the box (`deploy/devbox/backup.sh`; to S3 only when the owner sets a bucket). Redis (Valkey), the SQS queue and the AWS secret slots are set up but unused |
| **5. Outside services** | Privy, Coinbase prices, Alpaca (stocks), the RPC provider, CoW Protocol, Stripe and MoonPay through Privy (bank and card), Coinbase Onramp, Expo push; for testing, Cloudflare's quick tunnel | Privy (web login; the API checks its tokens; for the owner's real-money crypto, the API reads the owner's wallet, Osprey's key on it and Osprey's policy from Privy's server API, api.privy.io, when crypto is turned on), Coinbase (the list of USD coins Demo trades, their prices and candles for the API and the engines, and each coin's price history for the app's charts), Alpaca (Osprey's paper account for Demo stocks and their stock mixes; the owner's own live account for real-money stocks, at api.alpaca.markets, with the owner's live key; invited customers' own live accounts, with the token from Alpaca's sign-in (env=live); with Osprey's key, stock prices and bars from the free IEX feed, daily bars from the SIP feed (free when over 15 minutes old; IEX if refused) the API reads for engine-stocks, the market's hours and the list of stocks), the free public RPC, the Cloudflare tunnel; for real-money crypto (built, not live yet): orders at CoW Protocol (`x402.cow.fi`), Base mainnet through a free-tier RPC provider, and Privy signing with Osprey's key |
| **6. Blockchain** | Base | The Base Sepolia test wallet is out of the app. Base mainnet (chain 8453) only for the owner's real-money crypto: built, not set up yet |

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

#### Open a paper account (built)

The app opens on paper until the person has a real-money account: their own live Alpaca account is connected, or they have
turned real money on for stocks or crypto (`realMoney.started` in GET /me, worked out by the API from those records).
After that it always opens on real money, and Account switches between the two. In paper, a mustard bar on every screen
says Paper money and has Go to real money.

Until Alpaca lets Osprey's sign-in app connect, the owner's paper account can trade stocks with the owner's own Alpaca
paper key instead (`OWNER_PAPER_KEY_ID`, `OWNER_PAPER_SECRET_KEY` in the box's `.env`, with `REAL_MONEY_PRIVY_DID`;
owner, 2026-12-24): it then counts as connected, with no sign-in. Everyone else's paper account still connects with
Alpaca's sign-in.

```mermaid
sequenceDiagram
  autonumber
  actor U as Customer
  participant A as Osprey app
  participant API as App API
  participant DB as Postgres
  participant AL as Alpaca (the customer's own paper account)
  U->>A: a first login, or Account, Open your paper account
  A->>API: every request now carries X-Osprey-Book: paper and the Privy token
  API->>DB: first time only: the user paper:DID, 10,000 USD of paper cash, a copy of the stock level, and the Alpaca paper connection the customer already had, if any
  API-->>A: the paper account: its own strategies, rules, limits, pause, permission, approvals, Activity and inbox
  Note over U,DB: Crypto works at once, at live prices, for every coin Coinbase prices in USD
  U->>A: Stocks: connect your Alpaca paper account (free)
  A->>API: a stock order before that is refused (403 paper_account_needed)
  API->>AL: after Alpaca's sign-in, stock orders go to the customer's own paper account
  U->>A: Add cash puts in more paper cash at once (POST /account/cash, a transfer of kind paper; there is no bank), Reset gives 10,000 USD again; Go to real money drops the header
  Note over A,API: Every real-money check asks for a privy: or real: user, so nothing sent with the paper header can reach real money. The app keeps each book's answers apart
```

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
    API->>C: every online USD coin and its price, in one call (and 5-minute candles of coins in use every 5 minutes)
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
  API->>API: checks: a stock we offer, kill switch, your stock access, enough free stock cash and free shares (cash only, no margin, and what your stock mixes and rules keep is left out), your limits (one daily limit for crypto and stocks)
  Note over API: Stock access (the risk quiz flow below). Training wheels: only the funds on Osprey's list, one hand trade a day in each holding (an order waiting for the open counts until it fills), at most 50% of the stock account in one (in Demo, your own hand orders' shares against the shared account, never stock mixes' shares). Standard adds single stocks and other funds. Leveraged and inverse funds only in God mode. Sells are never locked.
  API->>DB: the stock order, saved before it is sent (its id is Alpaca's client order id: never twice)
  API->>AL: a market order for the day: a buy in dollars, a sell in shares (never more than are free, whatever the fill price). It waits for the open if the market is closed
  AL-->>API: accepted, or filled
  API->>DB: Activity: "Sent", then "Bought" when Alpaca says it filled
  Note over API,AL: No answer, or a server error (5xx): it may be at Alpaca, so it is kept as "unknown" and matched back by its id. The app is told Osprey couldn't tell if Alpaca got it (broker_unsure, never "said no"), so check the orders before trying again
  loop every minute (and when the app lists orders)
    API->>AL: each open order, by our id
    API->>DB: fills and refusals into Activity, and an inbox message for an order that waited for the open
  end
  A->>API: stock account
  API->>AL: cash, holdings
  API-->>A: Alpaca's figures (the broker's record wins). Home adds them to the crypto total
```

Paper stocks run in the customer's **own Alpaca paper account** (next flow); until it is connected, a paper stock order is
refused (403 `paper_account_needed`). Osprey's own paper account is never traded (only the server's tests share it). Paper
stock cash is separate from paper crypto cash; nothing moves between them. Osprey's key, for prices, is read from the environment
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
  U->>A: in the paper account: Account, Stocks, Connect with Alpaca
  A->>API: start
  API->>DB: a sign-in with a random state (15 minutes)
  API-->>A: Alpaca's sign-in address (paper accounts only)
  A->>AL: opens Alpaca's own page over the app (a sheet on iPhone, a Chrome tab on Android, a small window on the web), where the customer signs in and picks a paper account
  AL->>API: back to the registered redirect address (/api/brokers/alpaca/callback) with a code and the state
  API->>AL: code + client secret for a token (api.alpaca.markets/oauth/token)
  API->>AL: the token reads the paper account (it must work)
  API->>DB: the token, encrypted with BROKER_TOKEN_KEY, and Activity: connected
  A->>API: checks every 5 seconds; once connected, the app closes the sheet (iPhone) or window (web); on Android the customer closes the tab
  Note over A,AL: From now on this customer's stock orders, cash and holdings use their own paper account. Prices still come from Osprey's key (one feed). Disconnect deletes the token.
```

The redirect address must be registered with Alpaca. On the dev box it is `http://localhost:8000/...` (the port
forward) by default; with the fixed address set up (`PUBLIC_URL`), the install points it at
`PUBLIC_URL/api/brokers/alpaca/callback`, which never changes. A phone through the quick tunnel needs that tunnel's
address registered each time (`deploy/devbox/README.md`).

#### Connecting your own broker through SnapTrade (built; the owner only until `SNAPTRADE_FOR=all`)

```mermaid
sequenceDiagram
  autonumber
  actor U as Customer
  participant A as Osprey app
  participant API as App API
  participant ST as SnapTrade
  participant DB as Postgres
  U->>A: Account, Add an account: picks one (Coinbase, Kraken, Webull, Public, E*TRADE, tastytrade, Moomoo)
  A->>API: POST /brokers/linked/connect
  API->>ST: first time: a SnapTrade user under a random name
  API->>DB: snaptrade_users: its secret, encrypted with BROKER_TOKEN_KEY
  API->>ST: a connect page for that broker, trading allowed
  A->>ST: opens the page over the app; the customer signs in at their broker
  A->>API: GET /brokers/linked every 5 seconds until it is connected
  API->>ST: connections, accounts, cash and holdings (kept 60 seconds in memory)
  API->>DB: linked_brokers and Activity "Connected your ... account"
```

**Trading stocks there** (built; not yet tried with a real order): the Stocks switch on one account makes it the
person's real-money stock account instead of Alpaca (`stock_homes`). Every stock order then goes through the same
`stocks.send`, with the same REAL MONEY switch and caps, to `snapbroker.py`, which places it at SnapTrade
(`POST /trade/place`) and keeps the broker's order id (`snaptrade_orders`). A lost answer is looked for in the account's
orders, never sent again. Picking, leaving or losing the account turns real money for stocks off (the switch turns it on
again with the REAL MONEY typed for it); nothing falls back to Alpaca. Customers can trade only at brokers in `brokerlinks.TRIED` (none yet); the owner at any.

**Trading crypto in a connected Coinbase** (built; the owner only, `coinbase/gate.py` CUSTOMERS; not yet tried with a
real order): a book of its own, the user `coinbase:<did>`, reached with the header X-Osprey-Book: coinbase. It is a real
book like the one of the wallet on Base (`accounts.is_real`), with its own switch (typed REAL MONEY), strategies, rules,
recurring buys, limits, permission and pause, and the two never share money. `venue.py` answers what the trade checks ask
of either. The `REAL_MONEY_CRYPTO_*` caps and dry run hold here too, counted for this book alone; coins already in the
Coinbase count toward the most in coins.

```mermaid
sequenceDiagram
  autonumber
  participant R as Trade router
  participant DB as Postgres
  participant W as Coinbase worker (every 5 seconds)
  participant ST as SnapTrade
  R->>DB: real_swaps: the order, queued (one at a time per person)
  W->>ST: cash, coins, a quote and the fee (its preview, else 0.9%)
  W->>W: every check again, the price gap, the size (dollars or USDC, whichever is more)
  W->>DB: snaptrade_orders and the step, before anything is sent
  W->>ST: POST /accounts/{id}/trading/crypto: market, fill at once or cancel
  W->>ST: the order, until it is over
  W->>DB: what was filled, with that fee: fills, pools, Activity
  W->>ST: every 5 minutes: cash and coins
  W->>DB: coinbase_books: ok, drift or short; fees put right, money moved outside booked
```

A lost answer is looked for in the account's orders and never sent again; one not found in 3 minutes ends the trade,
pauses that book's automatic trading and tells the person to look in Coinbase. A Coinbase that holds less than the books
pauses it too. Disconnecting turns it off; nothing is sold.

**Its page** (Account, then the account) shows what is in it and its history: `GET
/brokers/linked/{link}/accounts/{account}/history` reads its last 100 deposits, withdrawals, trades and dividends from
SnapTrade, which updates them once a day; nothing is stored. Alpaca's page has the same from `GET
/stocks/account-history` (Alpaca's account activities). Osprey can't move money at a broker: Deposit and Withdraw say
how and open the broker's own site. Crypto in the wallet has its history from Osprey's Activity.

Disconnect removes the connection at SnapTrade; nothing is sold. Not offered in the paper account.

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
  Note over API,DB: God mode is on at once. Turn it off at once.
  Note over A,DB: Every stock order checks the access (the stock order flow above). Crypto has no customer level (stocks plan, decision 18).
```

Access comes from the level: no quiz yet, Cash-first and Steady are **Training wheels**; Balanced, Bold and Explorer
are **Standard**; **God mode** overrides both once it is on. The levels reuse the crypto strategies' names, so there
is one scale. The questions, scoring, caps and fund lists are placeholders for the owner's OK
(`docs/stocks-plan.md` section 4). Reset Demo leaves the stock level alone: it is the person's, not the account's.

#### A stock mix, decided once a session (built, Alpaca paper)

```mermaid
sequenceDiagram
  autonumber
  actor U as Customer
  participant A as Osprey app
  participant API as App API
  participant DB as Postgres
  participant N as engine-stocks
  participant AL as Alpaca (paper)
  U->>A: Strategies, Stocks: Steady mix, Start: 1,000 USD, Approve each trade, loss limit 20%
  A->>API: start (Your own stock mix also sends its settings and a finished Test it first)
  API->>API: checks: stocks on, the mix, your access for every holding, at least 100 USD, the mode (Auto: Standard or God mode, with the auto-trading permission), enough free stock cash
  API->>DB: stock_subscriptions: the run and its 1,000 USD, kept from the free cash of the paper account (Osprey's shared Demo account, or your own)
  loop every 5 seconds (the list is empty outside 10:00 New York time to 15 minutes before the close)
    N->>API: what is my work? (engine token)
    API->>AL: quotes (each holding's last close)
    API-->>N: runs not yet decided this session: settings, state, asOf (the last session that closed: SPY's last daily bar, so after a holiday the session before it), the run's book at the last close, a rev
  end
  N->>API: the S&P 500's (SPY's) last 240 daily closes up to asOf, once a session
  API->>AL: daily bars (fetched once a New York day, kept in memory)
  N->>N: stock_mix.decide(): the starting position, gain protection on or off, the monthly rebalance or (Osprey's mixes) the monthly check past 5 points, or a holding past its drift band
  N->>API: one decision for each run: its rev, its new state, and targets with why (or none)
  API->>API: drop it if the window has closed, the rev no longer matches, it is over 15 minutes old, or its trades can't be planned now (nothing is kept, so it is decided again 15 minutes on. When your own account needs a new sign-in, Activity and the inbox say so once a session)
  API->>DB: the state (the run is done for the session), and new targets become a stock_rebalances row, its trades planned at live prices
  alt Approve each trade (the card's Auto / Approve switch, on any access tier)
    API->>DB: Activity and inbox: "Steady mix wants to rebalance", to approve by 15 minutes before the close
    U->>A: Home: Approve (Face ID on the phone), or Skip
    A->>API: approve
    API->>API: every check again, and the trades planned again at today's prices
  else Auto-trade
    API->>API: placed at once
  end
  API->>DB: each trade's stock order and its stock_mix_orders link, saved before it is sent
  API->>AL: market orders: the sells, then the buys once every sell is final, sized to the cash there really is
  loop every 15 seconds
    API->>AL: the orders' status
    API->>DB: fills: the run's book, and Activity ("Bought 350 USD of SPY", with "Steady mix: monthly rebalance.")
  end
  Note over API,DB: Every 5 minutes: a run that fell past its loss limit from its high is paused (nothing is sold), and books the account no longer covers (shares sold outside Osprey) are trimmed.
```

A run's **book** (its cash and shares) is never stored: it is worked out from the fills of its own orders, so the
broker's record wins and many runs and Demo customers can share Osprey's one paper account. A hand order spends only
the account's **free** cash and sells only its free shares, by shares: what the stock mixes and stock rules keep is left out. The checks that a
mix's trades pass: the kill switch, a halted mix, Pause everything, the run's own pause, your access on buys, your own
limits, and for Auto the auto-trading permission and its caps. Training wheels' 50% cap and one trade a day are for
hand orders only. A skipped or expired rebalance trades nothing; the mix asks again in a later session if it is still
off its mix. Stop sells nothing: the shares stay in the paper account, yours to sell by hand. Disconnecting your own
paper account stops the runs in it, and Osprey stops following its orders not final yet. With engine-stocks stopped, stock mixes are not decided. The mixes, their splits,
the window and the loss limits are placeholders (`docs/stocks-plan.md` section 6, Built in step 4).

#### Test it first (built, Your own stock mix and stock rules)

```mermaid
sequenceDiagram
  autonumber
  actor U as Customer
  participant A as Osprey app
  participant API as App API
  participant DB as Postgres
  participant N as engine-stocks
  participant AL as Alpaca (market data)
  U->>A: Strategies, Stocks: build Your own stock mix (or Make it mine on an Osprey mix): holdings, gain protection, drop guard, drift band
  Note over U,A: Or Make a stock rule: its kind, stocks, settings, stop-loss and money
  U->>A: Test it first
  A->>API: the settings (a stock rule's: POST /stocks/rules/tests)
  API->>DB: stock_tests: the settings and the last closed session (the same settings within 24 hours get the same test back, and one test is in flight at a time)
  loop every 5 seconds
    N->>API: is there a test? (engine token)
  end
  API-->>N: the oldest waiting test (kind mix or rule), held for 3 minutes
  N->>API: daily bars: the holdings (a rule's stocks), SPY (and BIL with gain protection), about 11 years
  API->>AL: daily bars (SIP feed, free when over 15 minutes old, from 2016, or IEX if refused, Osprey's key), fetched once a New York day, kept in memory
  N->>N: a Nautilus BacktestEngine in its worker thread: decide() after each close, trades at the next open, 0.05% costs (0.01% for SPY, QQQ and DIA), 10,000 USD at the start (a rule: its money, or 10,000 USD of the shares it watches), the S&P 500 beside it
  N->>API: the result (up to 10 years: end value, yearly return, worst drop, weekly points, trades), or why it couldn't run
  API->>DB: done, or failed (a test not back after two tries, or within 10 minutes, fails too)
  loop every 2.5 seconds while it runs
    A->>API: the test
  end
  A-->>U: a chart against the S&P 500, said to be hypothetical, and Start this mix
  U->>A: Start: the amount, the mode, the loss limit
  A->>API: start Your own stock mix with the same settings and the test's ID (a rule: POST /stocks/rules)
  API->>DB: stock_subscriptions: the run (a rule: mix "rule:<template>", its settings fixed, its money kept from free stock cash under the account's lock)
```

The start needs a finished test (done or failed) of exactly those settings: a data gap never blocks a customer. The
five Osprey mixes have no Test it first and show no history figure until the lab's study (S3) gives them one.

A **stock rule** (Buy the dip, Price drop, Buy at a price, Take profit, Trailing stop; `stockrules.py`) is a run in
stock_subscriptions too, so its money, pause, Delete, the kill switch and the admin halt (`rule:<template>`) work as
for the mixes. A rule that buys keeps its own book: at least 100 USD kept from free stock cash, which hand orders,
mixes and other rules can't spend or sell. Take profit and Trailing stop keep no book: they sell only your own
free shares (on Osprey's shared Demo account, the shares your own orders bought), and their orders count as yours.
Settings are fixed once a rule starts, but its money can change; Delete sells nothing. At most 20 live rules (placeholder). How a rule is
checked once a day and trades follows.

#### A stock rule, checked once a day (built, Alpaca paper)

```mermaid
sequenceDiagram
  autonumber
  actor U as Customer
  participant A as Osprey app
  participant API as App API
  participant DB as Postgres
  participant N as engine-stocks
  participant AL as Alpaca (paper)
  U->>A: make a rule (Buy the SPY dip, stop-loss 10%, 1,000 USD), Test it first, then Start this rule
  A->>API: POST /stocks/rules with the finished test's ID
  API->>DB: stock_subscriptions: the rule (mix "rule:buy_the_dip"), its money kept from free stock cash under the account's lock
  loop every 5 seconds (the list is empty outside 10:00 New York time to 15 minutes before the close)
    N->>API: what is my work? (engine token)
    API->>AL: a Take profit or Trailing stop rule's paper account: your shares (kept 10 seconds, and a rule whose account can't be read waits)
    API-->>N: rules not yet decided this session (kind "rule"): the rule, its state, asOf, its facts (its book's cash and shares and its own fills, or for a rule that only sells, your free shares and what you paid), a rev
  end
  N->>API: each rule symbol's last 240 daily closes up to asOf, up to 40 symbols a request, once a session
  API->>AL: daily bars (fetched once a New York day, kept in memory)
  N->>N: stock_rules.decide(): splits first, then each open buy at its stop-loss or take-profit, then the rule's own buy or sale (at most one a symbol)
  N->>API: one decision for each rule: its rev, its new state, and actions with their label and why (or none)
  API->>API: drop it if the window has closed, the rev no longer matches (its facts changed), or it is over 15 minutes old, and leave out an action that doesn't fit the rule (a symbol it doesn't watch, lots that aren't open)
  API->>DB: the state (the rule is done for the session), and the actions become one stock_rebalances row: sells first, then buys, each leg with its label and why
  alt Approve each trade (the card's Auto / Approve switch, on any access tier)
    API->>DB: Activity and inbox: "Buy the SPY dip wants to trade", to approve by 15 minutes before the close
    U->>A: Home: Approve, or Skip (skipped or expired: it looks again after the next close)
    A->>API: approve
    API->>API: every check again, and the trade isn't planned again
  else Auto-trade (any access tier, with the auto-trading permission)
    API->>API: placed at once
  end
  API->>API: under the account's lock, each leg sized when it is sent: a rule that buys sells at most its book's shares (the lots it named) and buys with at most its own cash, and Take profit and Trailing stop sell their percent of your free shares then (on Osprey's shared Demo account, never more than your own orders' shares)
  API->>DB: each trade's stock order and its stock_mix_orders link, saved before it is sent
  API->>AL: market orders: the sells, then the buys once every sell is final
  loop every 15 seconds
    API->>AL: the orders' status
    API->>DB: fills: the rule's book and its open buys (lots, worked out from its fills), and Activity ("Sold 223.21 USD of SPY", with "Buy the SPY dip: stop-loss.")
  end
```

A rule is looked at once a session, on the last closed session's daily closes, and trades the next trading day from
10:00 New York time, so a stop-loss is not instant: a fast fall or a lower open can sell well below it. The checks a
rule's trades pass are the mixes' (the kill switch, a halted kind of rule, Pause everything, the rule's own pause,
your access on buys, your own per-trade and per-day limits, sales included, and for Auto the permission and its caps);
Training wheels' 50% cap and one trade a day are for hand orders only, and a Take profit or Trailing stop sale counts
as your trade in that holding. A refused, skipped or expired trade is decided again at the next look if it still
holds. A sale's lots are closed by its filled shares, so a part fill leaves the rest open. With engine-stocks stopped,
stock rules are not checked and their stop-losses don't act. Every range, the window and the 20-rule limit are
placeholders (`docs/stocks-plan.md` section 7).

#### A recurring stock buy (built, Alpaca paper)

You pick a stock or fund, an amount, and every trading day, a weekday each week, or the first trading day of each
month; it buys at 9:35 New York time, just after the open. The API alone runs it (no engine): its scheduler looks once
a minute.

```mermaid
sequenceDiagram
  participant App
  participant API
  participant DB as Postgres
  participant AL as Alpaca (paper)
  App->>API: POST /stocks/recurring (symbol, amount, every, weekday, mode)
  API->>DB: stock_recurring_buys: the buy and its next run
  loop every minute
    API->>DB: a run that is due?
    API->>AL: is the market open? (a holiday: the run waits for the next open)
    alt Auto-trade, with the auto-trading permission and within its cap
      API->>AL: a market order in dollars, with every check of a buy by hand
      API->>DB: stock_orders and Activity ("Recurring buy sent")
    else Approve each trade (or Auto-trade without the permission)
      API->>DB: the run waits until the close, with Activity and an inbox message
      App->>API: Approve (the same hand order) or Skip. At the close it lapses
    end
  end
```

A run due while trading is paused is skipped, not made up. Its order counts as a hand order (your access, Training
wheels' 50% cap and one trade a day). An Approve the checks refuse (not enough cash, Training wheels, your limits)
leaves the run waiting, with its inbox message, to approve again or skip; once an order was recorded for it (Alpaca
or a cap refused it, or its answer was lost) it waits no more. An Auto-trade run whose answer was lost says "Recurring
buy sent, answer lost", never "not made": the order sync writes how it ended. The 20-buy limit is a placeholder.

#### Real money for stocks, the owner only (built)

The owner, and nobody else, may trade stocks with real money, in the owner's own live Alpaca account, with hard caps
(owner, 2026-12-16; `docs/stocks-plan.md` decision 15). The app is not published. In the app this is the Stocks side;
while the switch is off its screens say how to turn it on. Real-money crypto has its own flows below.

```mermaid
sequenceDiagram
  autonumber
  actor O as The owner
  participant A as Osprey app
  participant API as App API
  participant DB as Postgres
  participant AL as Alpaca (live)
  A->>API: GET /stocks/real-money
  API-->>A: the owner (Privy user "privy:" + REAL_MONEY_PRIVY_DID, server set up): on or off, the caps, what is used. Anyone not invited (next section) gets only { available: false }
  O->>A: Account, Stocks, Real money for stocks: switch on, types REAL MONEY
  A->>API: POST /stocks/real-money { on: true, confirm: "REAL MONEY" }
  API->>AL: the live key reads its account (it must work)
  API->>DB: real_money_switches: on, and Activity "Turned on real money for stocks"
  Note over A,API: While on, the stock account's owner is "real": every stock screen says REAL MONEY, and new orders, mixes, rules and recurring buys say realMoney: true (409 if the server disagrees)
  O->>A: Trade, Stocks: Buy 50 USD of VOO, Review ("This uses real money: $50.00"), Confirm
  A->>API: the order, realMoney: true
  API->>API: every check of a Demo stock order (kill switch, Pause everything, your limits, your access)
  API->>DB: Osprey's real buys whose answer was lost (they may be at Alpaca)
  API->>AL: open buys (also ones placed in Alpaca's own app), then positions, for the caps
  API->>API: the caps (stocks.send, which every order passes): a buy over REAL_MONEY_MAX_TRADE_USD, or one that would take positions plus open buys past REAL_MONEY_MAX_TOTAL_USD, is refused and recorded as not traded. Sells are never capped
  API->>AL: a market order in dollars, with the live key (api.alpaca.markets)
  API->>DB: stock_orders (owner "real") and Activity. No answer, or a server error: kept as "unknown" (counted, matched back by its id), and the app says to check the orders before trying again (real_money_unsure)
  O->>A: switch off
  A->>API: POST /stocks/real-money { on: false }
  API->>DB: real_money_switches: off. The real-money mixes and rules stop, their waiting trades are skipped and real recurring buys end. Activity. Nothing is sold
```

- **Who:** on this path exactly one user, the Privy user whose DID is `REAL_MONEY_PRIVY_DID`. A device (Demo) user
  never is. Every real-money route and every lookup of the live broker checks it. Invited customers use their own
  accounts ([next section](#real-money-for-stocks-invited-customers-built-not-set-up-yet)), never this key.
- **The key:** `ALPACA_LIVE_KEY_ID` and `ALPACA_LIVE_SECRET_KEY`, the owner's own live key, only in the dev box's
  root-only `/opt/osprey/.env`; never in code, chat, logs or the app (nor the DID). Real money is off unless the live
  key, the DID and both caps (plain numbers above 0) are set and stocks are on (Osprey's paper key). The live key
  trades and reads the account; prices still come from Osprey's paper key.
- **The two brokers:** the paper broker can reach only paper-api.alpaca.markets; the separate live broker, made only
  from the live key, is the only thing that reaches api.alpaca.markets, and only for owner "real". No path falls back
  from one to the other.
- **Runs keep their account:** a mix or rule started on "real" stays there; a recurring buy made while on is pinned
  to real (real_money_recurring), and only within the cap a trade. A mix or a rule that buys starts on "real" only
  within the caps (400 real_money_cap): its money within the total, less what the live account has in stocks and
  what the other real-money runs keep (fails closed when the account can't be read), and its biggest buy (a mix's
  first buy of its largest holding, a rule's amount a buy) within the cap a trade. A paused rule always resumes,
  even over a lowered cap, so its stop-loss keeps protecting what it holds; its buys over the cap are refused at
  send. Turning it off stops them all (nothing is sold). With the key, the secret or the DID removed, a
  mistyped cap or Osprey's paper key missing, the switch reads as off and "real" can't trade; at the next start (the
  install) the API turns the switch off for good and stops the real-money runs and recurring buys (a ledger line
  says why; fail safe), so after fixing `.env` it needs REAL MONEY again.
- **Home:** the Stocks side shows the stock account, the Crypto side the wallet on Base; they are never added together.

#### Real money for stocks, invited customers (built, not set up yet)

Customers on the invite list may trade stocks with real money in their **own** live Alpaca account (owner,
2026-12-20; `docs/stocks-plan.md` decision 25). Alpaca is the broker and holds the money; Osprey only places the
customer's orders, within the caps. The owner keeps the path above (the server's live key, the port forward only) and
is never on the invite list. Nobody else sees any of it. Crypto stays the owner's only.

```mermaid
sequenceDiagram
  autonumber
  actor C as Invited customer
  participant A as Osprey app
  participant API as App API
  participant DB as Postgres
  participant AL as Alpaca (live)
  A->>API: GET /brokers/alpaca, GET /stocks/real-money
  API-->>A: for a Privy user on REAL_MONEY_INVITED_DIDS, or any when it says all (server set up): live { available, connected }, and the switch, the caps and whether there is an account. Anyone else: live { available: false } and { available: false }
  C->>A: Account, Stocks, Connect real-money account
  A->>API: POST /brokers/alpaca/live/connect
  API->>DB: a sign-in with a random state marked live (15 minutes)
  API-->>A: Alpaca's sign-in address, env=live
  A->>AL: opens Alpaca's own page over the app, where the customer signs in and picks their live account
  AL->>API: back to /api/brokers/alpaca/callback with a code and the state
  API->>API: still invited? (else 403, nothing kept)
  API->>AL: code + client secret for a token, then the token reads the account: it must be a live one (a paper account is refused, nothing kept)
  API->>DB: real money off first (a new account), then live_broker_connections: the token, encrypted with BROKER_TOKEN_KEY; Activity "Connected your real-money Alpaca account"
  C->>A: Account, Stocks, Real money for stocks: switch on, types REAL MONEY, then Face ID or a fingerprint (where the phone has one)
  A->>API: POST /stocks/real-money { on: true, confirm: "REAL MONEY" }
  API->>AL: the customer's token reads their live account (it must work)
  API->>DB: real_money_switches: on, and Activity
  C->>A: a stock order, mix, rule or recurring buy (realMoney: true)
  API->>API: every Demo check, then the caps: the server's REAL_MONEY_MAX_* or the customer's own lower ones (real_money_caps), against their own account's positions plus open buys. Sells are never capped
  API->>AL: the order, with the customer's own token (api.alpaca.markets)
  API->>DB: stock_orders (owner "real", this user) and Activity
```

- **Who:** every Privy user when `REAL_MONEY_INVITED_DIDS` is `all` (owner, 2026-12-20), or a Privy user whose DID is
  in it (comma-separated; only in `/opt/osprey/.env`), on
  a server with real money set up (the caps, Osprey's paper key for prices, the OAuth app and `BROKER_TOKEN_KEY`). A
  device (Demo) user never is. Taken off the list, a customer's switch is turned off at the next start, their
  real-money runs stop (nothing is sold), and a sign-in that comes back later is refused.
- **Their own account only:** each customer's live broker is made from their own token and used only for their own
  owner "real" orders; an order is refused if it would reach another customer's account, the owner's, or a paper one
  (the identity check in `stocks.send`). The owner's live key is never used for a customer.
- **Caps:** the server's are the most anyone may set; a customer may set lower ones in Account (POST
  /stocks/real-money/caps; an empty cap goes back to the server's). The lower of the two always holds, so lowering
  the server's caps lowers everyone's.
- **Turning off:** disconnecting, connecting another account, or a token the server can no longer read (a changed
  `BROKER_TOKEN_KEY`) turns the switch off and stops the real-money runs (nothing is sold; orders already sent still
  go through at Alpaca). Fail safe at the next start, as for the owner.
- **Through the tunnel:** customers can't use the port forward, so their real money works through the tunnel, with
  their own Privy login (the owner's stays local only). A fixed domain and the prod account come before customers
  beyond the invite list (`infra/PROD.md`).
- **Not set up yet:** Alpaca must approve Osprey's OAuth app for live accounts (the owner's task), and the box needs
  `REAL_MONEY_INVITED_DIDS` (`deploy/devbox/README.md`, Real money for invited customers).

#### Log in and see the wallet (built on the web; the phone needs the development build)

```mermaid
sequenceDiagram
  autonumber
  actor U as Customer
  participant A as Osprey app
  participant P as Privy
  participant API as App API
  participant DB as Postgres
  U->>A: Sign up or log in (one step): email, or Google, Apple or Microsoft once switched on in Privy's dashboard
  A->>P: email: send a code, check the code. The others: Privy sends the person to that company's page and back
  P-->>A: logged in, plus the wallet address (made on first login)
  A->>API: every request now carries the Privy token
  API->>P: Privy's public keys (kept for an hour)
  API->>API: check the token against them
  API->>DB: find or create the user (Privy ID, email)
  Note over U,DB: Without a login the app shows only the login screen. It opens on paper until there is a real-money account, then on Crypto for the owner and Stocks for everyone else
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
  N->>API: every 5 minutes: the model account's value and targets (shown on the strategy card), its strategy version and its trades, fees and slippage so far
  Note over N,API: Customers on their own settings, and Your own mix, are decided by the engine one by one: the next flow.
  Note over API,DB: A trade the system stopped (a pause, no permission, stale prices and so on) is owed, and catches up when the cause clears.
```

#### Live vs backtest: the drift check (built, pretend money)

```mermaid
sequenceDiagram
  autonumber
  participant C as Coinbase
  participant N as Nautilus engine (band command)
  participant API as App API and scheduler
  participant DB as Postgres
  actor O as Owner
  Note over N: the install starts a one-off bands container after every update; it skips a strategy version that has its band (GET /api/internal/bands/<slug>/<version>)
  C->>N: 90 days of 5-minute candles over REST (by hand: up to 3 years)
  N->>N: backtest the strategy's model account in a Nautilus BacktestEngine, then 2,000 block-bootstrap paths: the expected band for days 1 to 365
  N->>API: the band, with the engine token (POST /api/internal/bands/<slug>)
  API->>DB: strategy_bands, one row per strategy and version
  loop once a day per model account (the scheduler checks hourly)
    API->>DB: the model account's points since it started, its version and its trades (model_account_fills)
    API->>API: four checks against the band: return, worst fall, trades per 30 days, cost per trade. Judged from day 1 (marked early until day 14)
    API->>DB: drift_checks: the colour, each check and the days in a row below p1
    alt turned amber or red
      API->>DB: an inbox message to the owner (and a log warning)
    end
  end
  O->>API: /api/drift-check, with the admin token: the live line over the band
```

Nothing pauses on its own: the owner decides. The engine starts its model account again on every restart, so the
"early" mark starts again too.

#### Turn on Auto-trade (built as a pretend permission; Privy's signer and policy built for the owner's real money)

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
  Note over P: On the owner's real book (built): the permission covers BTC and ETH only, its caps never above Osprey's, and every swap it allows is still signed only within Osprey's Privy policy (the next flows). For customers, planned: the same signer and a policy per customer.
```

#### Turn real money for crypto on (built, not set up yet)

The owner (owner, 2026-12-16) and invited customers (off today), on the web, in REAL MONEY mode (Account, Osprey, Crypto). The app adds
Osprey's key to the wallet with Privy's `addSigners` (the signer and policy IDs come from GET /api/real-money), then
asks the server; if the server refuses, the key is removed again. Turning off asks the server first, then removes
the key with `removeSigners`. Code: `apps/mobile/src/screens/account/RealCryptoSection.tsx`. The swaps: [the next flow](#a-real-money-crypto-swap-built-not-set-up-yet).

```mermaid
sequenceDiagram
  autonumber
  actor O as Owner
  participant A as Osprey app (REAL MONEY)
  participant P as Privy
  participant API as App API
  participant B as Base mainnet (RPC provider)
  Note over P: Once, on the box: privy-policy.sh picks the coins priced fairly on Base and makes Osprey's policy with the app secret only, owned by the osprey-policy-owner key (never on the box)
  O->>A: Real money, crypto: on, types REAL MONEY
  A->>P: addSigners: Osprey's key (osprey-signer) on the owner's wallet, with exactly Osprey's policy (Privy asks the owner to allow it)
  A->>API: POST /api/real-money/crypto, X-Osprey-Book: real
  API->>B: chain 8453? the coins' contracts and CoW Protocol's
  API->>P: the owner's wallet (ID, address, owner), Osprey's key on it with exactly PRIVY_POLICY_ID, the policy's owner and rules
  API->>API: the policy must be exactly Osprey's for the cap and coins now, and its hash is kept
  API-->>A: on (the wallet stored, a ledger entry), or 409 with the reasons (the app then removes the key)
  Note over A,P: Off: POST { on: false } first (queued swaps cancelled), then removeSigners takes Osprey's key off the wallet
  Note over P: The policy allows signing an order at CoW that sells USDC (at most the cap on a swap plus 10%) for a coin traded, or a coin on Osprey's list for USDC, only when it pays the wallet it comes from, and approving those coins to CoW's relayer. Anything else is denied.
```

#### A real-money crypto swap (built, not set up yet)

The owner, and invited customers (off today). A hand trade, an approval, an Osprey mix or Your own mix in Auto, a rule,
a recurring buy or a catch-up on a real book goes through the same trade router and risk checks as Demo, then Osprey's
caps. It is not filled at once: it is queued as a swap, and only what Base says happened is booked. Code:
`trading/router.py`, `trading/risk.py` (the real layer), `realcrypto/swaps.py`, `cow.py`, `book.py` and `worker.py`.

```mermaid
sequenceDiagram
  autonumber
  participant R as Trade router and risk checks
  participant DB as Postgres
  participant W as Swap worker (one in the system)
  participant P as Privy
  participant X as CoW Protocol
  participant B as Base mainnet (RPC provider)
  R->>DB: checks and caps pass (a hand buy over a cap is refused, an automatic one cut, sells never capped): a real_swaps row, queued, one per trade key, with a deadline
  W->>DB: the wallet's oldest swap (one at a time per wallet)
  W->>B: balances and allowances at one block
  W->>W: the risk checks again (kill switch, pause, stopped strategy, caps at today's price), and a sell's next leg (at most the trade cap)
  opt a coin's first buy (and USDC's, the first time)
    W->>P: approve the coin to CoW's relayer, signed with Osprey's key and sent. The network fee comes out of the wallet's USDC
    P->>B: the approval, if the policy allows it
  end
  W->>DB: write ahead: the step, the order and a real_sign_log row
  W->>P: sign the order: sell exactly this for at least Coinbase's price less 1.5%, paid into this wallet, good for 90 seconds
  P-->>W: the signature, if the policy allows it
  W->>X: the signed order (the same one again until CoW has it)
  X->>B: the best offer among CoW's solvers fills it. They pay the network fee and take it from the price
  W->>B: the settlement contract: was this order filled? Then its receipt and Trade record
  W->>DB: a fill from what really moved, CoW's fee, the ledger with the BaseScan link, the trade filled
  Note over W: What became of an order comes from the chain, never from CoW. Another order is signed only once the last one can no longer fill, so no swap runs twice, whatever got lost. Nobody filled it: an automatic swap orders again at the price then, 3 in all, a hand swap ends and says so. No answer from Base for 30 minutes: one inbox note, and the wallet's queue waits. Past the deadline before signing: expired. Off: queued swaps are cancelled, the order placed is followed and booked. A strategy's swap that ends without trading is owed to catch-up.
  Note over P: Privy's policy refusing a swap, or a swap taking any other token out of the wallet, turns real money for crypto off.
```

Where the trades come from (each is a swap on its way, 'sending', until its receipt is booked):

- **By hand:** POST /api/trades with the X-Osprey-Book: real header and its own idempotencyKey (a UUID; the same one
  on a retry answers the same swap).
- **Approve each trade:** approving answers 'sending'; the approval becomes approved once its swap is booked, or
  failed (a strategy's trade is owed to catch-up).
- **Osprey mixes and Your own mix in Auto:** the engine's signals and decisions, sized counting the swaps already on
  their way; a buy may count on the cash of its sells on their way (the worker sends them first, in order).
- **Rules:** none for a coin while one of its swaps is on its way; a stop-loss's lot closes only once its swap is
  booked; a swap that ended without trading is tried again the next minute, at most 5 times a coin a day (one nobody
  filled near Coinbase's price doesn't count).
- **Changed in time:** switching a strategy, rule or recurring buy to Approve each trade, changing its settings, or
  a buy-at-price rule's coin or price, cancels its swaps not sent yet (source_changed).
- **Recurring buys:** a run that ends without buying for a passing cause is retried, as in Demo.
- **Catch-up:** what real money being off, a pause or a failed swap left owed, once crypto is back on.
- **The permission:** on the real book, the real coins only, its caps never above Osprey's. Its caps limit buys
  only: a sell (a stop-loss, a strategy's exit) goes out in legs whatever its size. A leg of a sell under way also
  goes on through a loss limit's pause.
- The real book refuses any coin or strategy that isn't BTC and ETH only (400 coin_not_real), and every route not
  listed in `main.REAL_ROUTES` (403 not_on_real_money).

#### Reconciliation and the hourly health check (built, not set up yet)

The swap worker also runs these for each wallet. Code: `realcrypto/reconcile.py` and `realcrypto/health.py`.

```mermaid
sequenceDiagram
  autonumber
  actor O as Owner
  participant W as Swap worker (one in the system)
  participant DB as Postgres
  participant P as Privy
  participant B as Base mainnet (RPC provider)
  Note over W: Every 30 seconds while the app is open, else every 5 minutes, and only while no swap is on its way or ended in the last 30 seconds, on or off
  W->>B: USDC, each traded coin's token (WETH, cbBTC...) and any other listed coin it holds, at one block
  W->>DB: each coin against the books (all pools). More on chain: received into free cash or coins (a transfers row, "Received on Base"; under 50 cents of USDC is "Small change" from rounding). Less: taken from free cash or coins ("Sent from Base")
  W->>DB: real_wallets: the balances, ok, drift or short, and the difference
  W-->>O: short (less than the books even after free cash): automatic trading paused, every real trade refused, one inbox note
  Note over W: Every hour while crypto is on
  W->>B: chain 8453, the coins' contracts and CoW Protocol's
  W->>P: the wallet, Osprey's key on it with exactly PRIVY_POLICY_ID, the policy's owner and rules (the same hash as at turn-on)
  W->>DB: anything wrong: crypto turned off, queued swaps cancelled, an inbox note. Privy or Base not answering: tried again in 5 minutes
  Note over W: Every alert also goes to the owner's own inbox (the Stocks side); its GET /real-money tells the app what waits on the real book
```

#### The app's REAL MONEY mode (built, web only)

The owner, on the web through the box's port forward (the app isn't published, and the phone has no real money; the
API refuses the owner's real money through the tunnel), and invited customers from the public address (off today).
Everyone else has only the Stocks side with real money.

- **The top switch** reads Crypto | Stocks for someone who may use real crypto (`me.realMoney.allowed`), and for
  everyone in a paper account. Crypto shows the five tabs on the person's real book, under a red bar that says Real
  money, your wallet on Base; Stocks shows them on their Alpaca account. A reload starts on Crypto once they have
  turned crypto on (`me.realMoney.cryptoStarted`), on Stocks if only that has real money, else on paper.
- **Home's Get started** leads there: turn on crypto, add money, set a loss limit, choose what runs on it.
- **The book header in one place:** `apps/mobile/src/api/client.ts` adds X-Osprey-Book: real (or coinbase) to the routes in
  `main.REAL_ROUTES` only, never to stocks (the owner's real-money stocks are on the Privy user), and refuses any
  other route on the real book before it is sent (the pretend bank, dev tools). A request keeps the book it started
  in. The cache (`api/hooks.ts`) keeps each book's answers apart and forgets them all on a switch, so one side's number
  never shows on the other.
- **Base or Coinbase:** the Crypto side shows one crypto book at a time, the wallet on Base or their own Coinbase
  (header `coinbase`). Switch in the red bar, or open either in Account; the device remembers the last one.
- **Which account a strategy runs in:** the one picked under Run it in on its form (`components/RunIn.tsx`), kept there
  for good. Picking one switches the book shown, so the form reads and sends to that book only. Strategies' Running list
  (`screens/strategies/Running.tsx`) reads every book the person has, and a row's Auto / Approve goes to its own book.
- **Trade:** the coins `REAL_MONEY_CRYPTO_COINS` lists from the 35 checked Base coins of `packages/shared/real-coins.json`
  (BTC and ETH, as cbBTC and WETH, when unset; each listed only after the liquidity check). Review shows the caps, the price guard and a sell's legs, and makes
  one idempotency key per Review (a retry after a lost answer sends the same one). Then Sending, followed from GET
  /api/real-money, to Done with the BaseScan link, or Failed with why.
- **Crypto** (Account, Osprey), one page: what is in it, Deposit (the address to send USDC to, or Add money: bank
  or card in Privy's window), Withdraw, the coins, the history, the switch (first while crypto is off), whether the
  wallet matches the books, and Export key.
- **Fees and CoW's terms** show before every trade and before crypto is turned on (`SwapTerms`; CoW's terms for apps
  ask for it).

```mermaid
sequenceDiagram
  autonumber
  actor O as Person
  participant A as Osprey app (REAL MONEY, web)
  participant P as Privy
  participant B as Base mainnet
  participant API as App API
  O->>A: Account, Osprey, Crypto, Withdraw: address (their Coinbase account, say) and amount
  A->>A: the guard (lib/realSend.ts): the wallet the books follow, no swap on its way, not a coin's contract, at most the balance less 10 cents for the fee, and a warning past free cash
  O->>A: reads the full address and the amount, and says Send
  A->>P: a USDC transfer on Base (useTransfer, the only transfer the app may ask for), signed by the person's own login (Osprey's key can't send)
  P->>B: the transfer, its network fee taken out of the same USDC
  A->>P: did it land? (every 3 seconds, for up to a minute)
  API->>B: reconciliation (within a minute while the app is open) books it as Sent from Base
  O->>A: Export key: Privy's own window shows the wallet's key to that person only. Osprey never sees it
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
  Note over API: On the owner's real book (built): the same decisions, BTC and ETH only. Each trade becomes a swap (the real-money swap flow). For customers, planned: the same, perhaps as a separate rules service.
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

#### Add money by bank or card (built for the owner's wallet, web only)

Account, Osprey, Crypto, Deposit, Add money. Osprey's server takes no part until the USDC is on Base. The app keeps the
payment on the device while it is out (`lib/addMoney.ts`, `state/payment.ts`): not sure, sent, confirmed or arrived.
`REAL_MONEY_CRYPTO_DEPOSIT_TEST=1` puts the owner's window in the partner's test mode.

```mermaid
sequenceDiagram
  autonumber
  actor U as Owner
  participant A as Osprey web app
  participant P as Privy's window and its payment partner (Stripe or MoonPay)
  participant B as Base
  participant API as App API
  U->>A: Add money
  A->>P: USDC on Base, to the wallet the books follow
  U->>P: ID check the first time, then pay by bank or card (fee shown first)
  P-->>A: submitted (closed before the partner confirmed it) or confirmed
  P->>B: send USDC to the wallet
  API->>B: read the wallet (every 30 seconds while the app is open)
  API->>API: book it once as "Received on Base", into free cash
  API-->>A: GET /real-money, wallet.received: what arrived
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

#### An Auto-trade swap with real money (built for the owner, not set up yet)

The main money path: an Osprey mix or Your own mix on Auto-trade, on the owner's real book, and on invited customers'
(off today). No Redis and no queue service: the engines post to the API as in Demo, the real_swaps table is the queue,
and the API's one swap worker makes each swap. Code: `trading/router.py`, `trading/risk.py`, `realcrypto/worker.py` and
`book.py`.

```mermaid
sequenceDiagram
  autonumber
  participant N as Nautilus engine
  participant API as App API (trade router, risk checks)
  participant DB as Postgres
  participant W as Swap worker (one in the system)
  participant P as Privy
  participant X as CoW Protocol
  participant B as Base mainnet (RPC provider)
  actor O as Owner
  N->>API: signal (or a decision for the owner's own settings): hold 25 percent BTC
  API->>DB: the signal, once, and who subscribes in which mode: the owner's real-book sleeve on Auto
  API->>API: size it from the sleeve, counting swaps already on their way, then risk checks, the permission (the coins traded, caps never above Osprey's) and Osprey's caps (a buy cut to fit, a sell never capped)
  API->>DB: trade intent (one per signal and pool) and a real_swaps row, queued, with a deadline (the signal's expiry, at most 10 minutes)
  W->>DB: the wallet's oldest swap
  W->>B: balances and allowances at one block
  W->>API: every check again at today's price (switch, kill switch, pause, the strategy still on, the permission, the caps)
  W->>DB: write ahead: the step, the order and a real_sign_log row
  W->>P: sign the order with Osprey's key, only if the policy allows it (it pays the same wallet)
  W->>X: the signed order, good for 90 seconds
  X->>B: CoW's best solver fills it and pays the network fee
  W->>B: filled? the receipt and the Trade record
  W->>DB: a fill from what really moved, the ledger with the BaseScan link, the trade filled
  W-->>O: the inbox (an Auto fill), and Activity
  Note over W,DB: A swap that ends without trading (expired before signing, stopped when checked again, filled by nobody) is owed to catch-up where Demo would owe it, and made when the cause clears. A dry run only writes what it would have done. Approve each trade: the same swap starts when the owner taps Approve.
```

*Later, if the number of customers needs it:* Redis and the SQS trade queue between the engines and the router, push for
approvals, and more than one worker.

#### A strategy from the lab to production (planned)

```mermaid
flowchart LR
  research["Lab: research, backtests, validation"] --> approve{"Owner approves"}
  approve -->|"yes"| tag["Tagged commit and export<br/>exports/name/config.yaml"]
  tag --> pkg["Versioned Python package<br/>strategy code only"]
  pkg --> engine["services/engine<br/>pins the package, export and model hash,<br/>refuses to start on a mismatch"]
  pkg --> api["services/api<br/>reads names and settings, never decides"]
  today["Today: services/strategies<br/>five crypto stand-ins (one per risk level) and your own mix,<br/>five stand-in stock mixes and your own stock mix (lab study S3 replaces the five),<br/>decided only by the engines (the API reads their names and settings)"]

  classDef planned fill:#f4f4f4,stroke:#888,stroke-dasharray:5 4,color:#333
  classDef built fill:#E3F1DF,stroke:#4E8A3E,color:#1E2B38
  class research,approve,tag,pkg,engine,api planned
  class today built
```

No strategy code is ever copied between the repos. Until the lab approves a strategy, the alpha runs five crypto
placeholders and five placeholder stock mixes from `services/strategies`; the engines' parity tests already check
that Nautilus decides exactly like calling their `decide()` directly (engine-stocks' backtest too, for the five
stock mixes and an own mix).

### Who reads and writes what

| Store | Holds | Written by | Read by |
|---|---|---|---|
| **Device storage** (built: the phone, or the browser on the web) | `osprey.device.v1`: a device ID, made once (the API's name for a visitor who hasn't logged in). `osprey.hints`: whether the ⓘ hints show (Account's Hints switch). Nothing else: money, trades and settings are in Postgres. On the web, Privy's SDK keeps its own login session | App | App (sends the ID to the API as `X-Device-Id`; shows or hides the hints) |
| **Postgres** (built: Postgres 17 in Docker on the dev box; SQLite when the API runs on its own) | Users (Privy or device: limits, pause), accounts, pools and holdings, subscriptions (with each one's settings and the strategy's memory of its position), fee budgets (one per subscription that picked its own), monthly loss limits (one per user who set one), auto top-ups (one per crypto subscription or stock mix that has one on), rules and their lots, recurring buys, permissions (pretend), bank links and transfers (pretend), signals, trade intents (one per signal and pool), approvals, fills, catch-ups, the ledger (append-only), inbox, value snapshots, model accounts and their points, the live vs backtest check (strategy_bands: each strategy version's expected band; model_account_fills: the model account's version, trades, fees and slippage; drift_checks: each model account's colour of the day), platform settings (kill switch, halted strategies), stock orders (each order sent to Alpaca, with Alpaca's status and fill copied back), broker connections (a customer's own Alpaca token, encrypted), sign-ins in progress, stock profiles (the quiz's answers and suggestion, your stock level, when God mode was asked for), and the stock mixes: stock_subscriptions (each run: a stock mix or a stock rule, with mix "rule:<template>"; its money, mode, settings, the strategy's state, loss limit and high), stock_mix_orders (which stock orders a run sent: its book comes from their fills), stock_rebalances (a run's trades, waiting for an OK, being placed or over) stock_tests (Test it first of a mix's or a stock rule's settings, then the result or why it couldn't run) and stock_recurring_buys (a stock or fund bought on a schedule at the market open, and a run waiting for your OK); real money: real_money_switches (one row per user who has used the switch: on or off, and when it changed; only the owner's and invited customers' rows count; the API turns a row off at start when its user isn't allowed any more or has no account to trade in), real_money_caps (a user's own lower caps, at most the server's), live_broker_connections (an invited customer's own live Alpaca token, encrypted with BROKER_TOKEN_KEY; deleted on disconnect) and real_money_recurring (the recurring buys made while real money was on, which buy with real money); real money for crypto (built, not set up yet): the owner's real book is a user of its own, "real:<did>" (kind "real", an account starting at $0, never reset), real_wallets (the owner's wallet on Base and the crypto switch: on or off, who changed it and when, whether it was turned on in a dry run; turned off at start without its config, or when the dry run has ended since; when a mined swap last proved Privy keeps the pinned nonce), real_swaps (each real swap, queued to confirmed or ended, in the wallet's order, with the step, nonce and transaction in flight; written by the trade router when a trade is accepted and by the swap worker, and cancelled by the switch; the wallet's balances, ETH for fees and whether they match the books are written by reconciliation, and the last passed health check by the health check; reconciliation also writes transfers rows, completed at once, for money that came into or left the wallet outside Osprey) and real_sign_log (the signing audit log: every signing asked for, append-only, calldata kept as a hash only, with an approve's amount for the 24-hour sums). Copied every night by `deploy/devbox/backup.sh` (below). Planned: price history, Row-Level Security per customer | The App API only: its routes, the trade router, the scheduler, and the engine intake (the engines post signals, model-account status, expected bands, each customer's decisions, and engine-stocks' decisions and test results to the API; they never touch the database) | The App API only (for the app, the risk checks, the scheduler, the tax export, and the work lists and tests it hands the engines) |
| **API memory** (built) | The coin list and live prices (one Coinbase call every 15 seconds; until the first answer, the featured coins of `packages/shared/coins.json`) and 5-minute candles of coins in use, the featured ones refilled at start and others by the next 5-minute candles job after a rule first asks (a coin Coinbase stops listing leaves the set); each coin's day, week, month and year of prices for the coin page's chart, fetched when asked and kept 1 minute to 6 hours; the per-account locks; Privy's public keys, kept for an hour; for real-money crypto, the swap worker's next look at the chain per swap, and an order's signature until CoW has the order, all forgotten at a restart, when the worker carries on from what real_swaps and real_sign_log hold (an order whose signature is lost just runs out); from Alpaca: the stock list (12 hours), the market's hours (1 minute), stock quotes (15 seconds), stock charts (1 minute to 6 hours), each stock account's cash and holdings (10 seconds; the owner's real-money account too), and daily bars for engine-stocks (SPY, Test it first's holdings and the stock rules' symbols; each symbol fetched once a New York day, up to about 11 years, kept until the next day) | The API | The API (prices for fills, checks, rules and charts; daily bars for engine-stocks) |
| **Engine memory** (built) | Each engine's model account, its strategy's state and peak value, its bars, the newest work list, and signals and decisions waiting to be sent. engine-stocks: SPY's daily closes for the last few sessions, each stock rule symbol's last 240 daily closes for the last few sessions, which runs it decided lately (by rev), and the one Test it first it is running (with its daily bars) and its answer until the API takes it. Nothing of a customer's is kept only here: a restart starts the model account again at 10,000 pretend USD and fetches the work list again (a test it was running is offered again) | The engine | The engine |
| **Privy** (partly built) | The login, the wallet and its keys; for the owner's real-money crypto, Osprey's policy and Osprey's key on the owner's wallet (built, not set up yet) | App (login; for the owner's real-money crypto, adding and removing Osprey's key, the owner's own USDC sends on Base mainnet and Export key; later approvals and cash-outs for everyone); `deploy/devbox/privy-policy.sh` (makes Osprey's policy once, with the app secret only); the API's swap worker (built: the owner's real-money swaps, sent signed by Osprey's key) | App, API (Privy's public keys, to check logins; the owner's wallet, Osprey's key on it and Osprey's policy, checked when real money for crypto is turned on, every hour by the swap worker's health check, and by the check command) |
| **Base blockchain** (testnet; mainnet for the owner's crypto) | Each customer's coins. The truth for real balances; Demo trades never touch it | Privy (on Base mainnet, the owner's real-money swaps, asked for by the API's swap worker, and the owner's own USDC sends out, approved in Privy's window from the app's REAL MONEY mode; built, not set up yet), later the ramp partners (USDC in) | the API (Base mainnet, for the owner's crypto: balances, allowances, nonces, receipts and logs, through the RPC provider, by the swap worker, reconciliation every 5 minutes and the hourly health check); later the Trade router, Rules and Chain watcher |
| **Dev box settings** (built: `/opt/osprey/.env`, root only) | The engine and admin tokens, the database password, the public Privy App ID, dev tools on, pretend money on people's own books off (`PRETEND_MONEY`; paper accounts don't need it), Osprey's Alpaca paper key and its OAuth app's client ID and secret (added by hand: `deploy/devbox/README.md`), the key that encrypts customers' broker tokens (made by the install); for real money, the owner's live Alpaca key, the owner's Privy DID and the two caps (added by hand); for real money for crypto, the Privy App Secret, Osprey's signing key (osprey-signer), its key quorum ID, the policy owner's key quorum ID and the RPC URL (asked on screen by the install, never shown), the caps and the dry run (set by the install), and the coins and PRIVY_POLICY_ID (set by `deploy/devbox/privy-policy.sh`); BACKUP_S3_BUCKET only if the owner adds it | The box's first start, `deploy/devbox/install.sh` and `deploy/devbox/privy-policy.sh` | Docker Compose: Postgres, the API, the engines; `deploy/devbox/backup.sh` (the database name and the bucket) |
| **Alpaca paper accounts** (built: Osprey's, and each connected customer's own; outside us) | Demo stocks' cash, holdings and orders: the record for stocks. Alpaca's pretend money. Orders come from hand trades, from stock mixes and from stock rules; on Osprey's shared Demo account each run keeps its own book (from its orders' fills), a hand order uses only the free cash and free shares, and a Take profit or Trailing stop rule sells only your own free shares | The API (orders, with Osprey's key or the customer's token) | The API (cash, holdings, order status), for the app and the stock mixes' books |
| **Alpaca live account** (built: the owner's own only; outside us) | The owner's real-money stocks: cash, holdings and orders, the record. Real money. Orders only from the owner's hand trades, mixes, rules and recurring buys made while the switch was on, within the caps | The API (orders, with the owner's live key; only for owner "real" and the owner) | The API (cash, holdings, open buy orders, order status), for the app and the caps |
| **Redis** (Valkey runs on the dev box; unused) | Planned: signal stream, live prices, rate limits, Nautilus cache | Planned: Nautilus engine, price feed | Planned: Trade router, Rules, Risk engine |
| **Trade queue** (SQS set up, unused) | Planned: one job per customer per signal, and failed jobs. Today the API works each signal itself, one account at a time | Planned: Trade router | Planned: Trade router workers, a person for failed jobs |
| **Secret store** (KMS and Secrets Manager set up, empty) | Planned for prod, before any customer: the Privy app secret, the signing key, RPC and ramp keys. Until then the owner's real-money keys are in the dev box settings (above) | The owner, by hand | API, Trade router (the only service that may use the signing key) |
| **Database copies** (built: `/opt/osprey/backups` on the dev box, root only; S3 only when the owner sets `BACKUP_S3_BUCKET`, off by default) | A pg_dump of the whole database every night at 03:17 UTC, the newest 14 kept; never the `.env` | `deploy/devbox/backup.sh`, run by cron (`/etc/cron.d/osprey-backup`, written by the install) | The owner: `backup.sh test` (a restore into a scratch database) and `backup.sh restore` ([real-money-crypto.md](real-money-crypto.md), Backups and restore) |
| **Locked archive** (planned) | Copies of the ledger and audit log that cannot be changed or deleted | Scheduled export | Investigations, taxes |

**Never stored by us:** customers' wallet keys, the owner's too (Privy keeps them; Osprey's own signing key for the owner's crypto is in the dev box settings and can only sign what Osprey's Privy policy allows), ID documents, bank and card details (the ramp partners will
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
