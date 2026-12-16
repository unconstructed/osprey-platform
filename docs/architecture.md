# How Osprey fits together

The system in layers: what people use, where it runs, our services, the data, the outside services we call, and
the blockchain.

- **Last checked:** 2026-12-16 (real money for stocks, the owner only: the owner's own live Alpaca account, the switch and its two tables, the caps, and the app's REAL MONEY marks; before that the app's stock rule screens: Your stock rules on Strategies, Stocks, make one, Test it first, its page; before that stock rules checked once a day: engine-stocks decides them on daily closes and the API trades them; before that their runs, money and Test it first; before that the stock mixes: Osprey's five, Your own stock mix, Test it first and engine-stocks), against this repo's code (the testnet alpha: `docs/alpha-spec.md`, `apps/mobile`,
  `services/`, `compose.yaml`, `deploy/devbox/`) and the lab's plan (`unconstructed/osprey`, `docs/app/technical.md`
  and `repos.md`, commit `a407f7b`). The plan has the full design; if they disagree, the plan wins for the real
  product, `docs/alpha-spec.md` wins for the alpha, and this page gets fixed.
- **Every outside service**, what it does, how and why we use it, is listed in
  [third-party-services.md](third-party-services.md).
- **Agents keep it current** (CLAUDE.md, rule 6; the `system-architect` agent checks it). See [Keeping this page current](#keeping-this-page-current).
- **Shows the testnet alpha.** Pretend money at live prices: accounts, trades and the bank are pretend and kept by
  the App API in Postgres. Only the web wallet touches the blockchain (Base Sepolia). Demo stocks are the exception to
  "kept by the API": they run on an Alpaca paper account (Alpaca's pretend money), which keeps their cash, holdings
  and fills. A stock mix keeps its own book on that account, worked out from its own orders' fills. The one real-money
  exception (owner, 2026-12-16): the owner, and nobody else, may trade stocks with real money in the owner's own live
  Alpaca account, with hard caps ([the flow below](#real-money-for-stocks-the-owner-only-built)). Crypto stays
  testnet. Each piece is marked built, partly built or planned.

## The layers

![Osprey's layers, from the app down to the blockchain](architecture/osprey-architecture.svg)

**Visio file:** [osprey-architecture.vsdx](architecture/osprey-architecture.vsdx). Download it and open it in Visio or
Visio for the web. It has two pages: **Layers** (the picture above) and **Detailed** (below). The Visio file and
both pictures are made by [`build_diagram.py`](architecture/build_diagram.py). To change them, edit that script and
run `python3 docs/architecture/build_diagram.py`. Changes made in Visio itself are lost the next time the script runs.

| Layer | What's in it | Today |
|---|---|---|
| **1. Application** | The Osprey app: one Expo codebase for iOS, Android and web. It talks to the App API, and on the web also to Privy and Base. It keeps only a device ID and the hints switch on the device. An admin dashboard later | Built: all five tabs on the API, with pretend money; a Crypto / Stocks switch on Home, Strategies and Trade; for stocks, a short quiz sets your level, and Account shows your access (Training wheels, Standard, God mode); Strategies, Stocks has the five Osprey stock mixes, Your own stock mix (build it, Test it first, then start it) and Your stock rules (make one: Buy the dip, Price drop, Buy at a price, Take profit or Trailing stop; Test it first, start it, then see its money, open buys, pause or delete it), and Home shows a stock mix's or a stock rule's trade to approve. Login and the wallet: web only. Phone: Expo Go, no login yet |
| **2. Hosting** | App stores, web hosting, our servers, and the front door to them (domain, HTTPS, firewall) | Testing only: the AWS dev box runs everything in Docker Compose, and the API serves the web app. You reach it through a Session Manager port forward (`localhost:8000`) or a free Cloudflare quick tunnel (for a phone, or Expo Go) |
| **3. Our services** | App API, Permissions, Ramps, Notifications, Nautilus engine, Rules, Trade router, Risk engine, Chain watcher | Built: the App API (FastAPI, one process holding the trade router, risk checks, rules, the scheduler, a pretend permission, a pretend bank, the inbox, the broker plug with its Alpaca adapter for stocks, your stock level and access: the quiz, the three tiers, God mode, and the stock mixes: runs, their books, rebalances and Test it first, and stock rules: each with its own money (or none, for a rule that only sells your shares), made after Test it first, paused or deleted, and its trades raised from engine-stocks' decisions, approved or auto-traded, and the owner's real-money switch for stocks with its caps) and seven Nautilus engines: five crypto stand-ins (one per risk level) and one for Your own mix, each also deciding for every customer on their own settings, and engine-stocks for the five Osprey stock mixes, Your own stock mix and each stock rule (live decisions once a session, on daily closes; Test it first in a backtest, for mixes and stock rules). Planned: the chain watcher, push, real ramps |
| **4. Data** | Postgres, Redis, trade queue, secret store, locked archive | Postgres: built (on the dev box; SQLite when the API runs on its own), now with the stock mixes' tables: stock_subscriptions (stock rules too), stock_mix_orders, stock_rebalances, stock_tests (rules' tests too), stock_recurring_buys, and the owner's real money: real_money_switches, real_money_recurring. Redis (Valkey), the SQS queue and the AWS secret slots are set up but unused |
| **5. Outside services** | Privy, Coinbase prices, Alpaca (stocks), the RPC provider, 0x, Coinbase Onramp and MoonPay, Expo push; for testing, Cloudflare's quick tunnel | Privy (web login; the API checks its tokens), Coinbase (prices and candles for the API and the engines, and each coin's price history for the app's charts), Alpaca (Osprey's paper account for Demo stocks and their stock mixes; the owner's own live account for real-money stocks, at api.alpaca.markets, with the owner's live key; with Osprey's key, stock prices and bars from the free IEX feed, daily bars from the SIP feed (free when over 15 minutes old; IEX if refused) the API reads for engine-stocks, the market's hours and the list of stocks), the free public RPC, the Cloudflare tunnel |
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
  API->>API: checks: a stock we offer, kill switch, your stock access, enough free stock cash and free shares (cash only, no margin, and what your stock mixes and rules keep is left out), your limits (one daily limit for crypto and stocks)
  Note over API: Stock access (the risk quiz flow below). Training wheels: only the funds on Osprey's list, one hand trade a day in each holding (an order waiting for the open counts until it fills), at most 50% of the stock account in one (in Demo, your own hand orders' shares against the shared account, never stock mixes' shares). Standard adds single stocks and other funds. Leveraged and inverse funds only in God mode. Sells are never locked.
  API->>DB: the stock order, saved before it is sent (its id is Alpaca's client order id: never twice)
  API->>AL: a market order for the day: a buy in dollars, a sell in shares (never more than are free, whatever the fill price); it waits for the open if the market is closed
  AL-->>API: accepted, or filled
  API->>DB: Activity: "Sent", then "Bought" when Alpaca says it filled
  Note over API,AL: No answer, or a server error (5xx): it may be at Alpaca, so it is kept as "unknown" and matched back by its id; the app is told Osprey couldn't tell if Alpaca got it (broker_unsure, never "said no"): check the orders before trying again
  loop every minute (and when the app lists orders)
    API->>AL: each open order, by our id
    API->>DB: fills and refusals into Activity, and an inbox message for an order that waited for the open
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
  A->>AL: opens Alpaca's own page, where the customer signs in and picks a paper account
  AL->>API: back to the registered redirect address (/api/brokers/alpaca/callback) with a code and the state
  API->>AL: code + client secret for a token (api.alpaca.markets/oauth/token)
  API->>AL: the token reads the paper account (it must work)
  API->>DB: the token, encrypted with BROKER_TOKEN_KEY, and Activity: connected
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
  API->>API: drop it if the window has closed, the rev no longer matches, it is over 15 minutes old, or its trades can't be planned now (nothing is kept, so it is decided again 15 minutes on; when your own account needs a new sign-in, Activity and the inbox say so once a session)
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
Settings are fixed once a rule starts; Delete sells nothing. At most 20 live rules (placeholder). How a rule is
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
      API->>DB: the run waits until the close; Activity and an inbox message
      App->>API: Approve (the same hand order) or Skip; at the close it lapses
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
(owner, 2026-12-16; `docs/stocks-plan.md` decision 15). The app is not published. Crypto stays testnet.

```mermaid
sequenceDiagram
  autonumber
  actor O as The owner
  participant A as Osprey app
  participant API as App API
  participant DB as Postgres
  participant AL as Alpaca (live)
  A->>API: GET /stocks/real-money
  API-->>A: the owner (Privy user "privy:" + REAL_MONEY_PRIVY_DID, server set up): on or off, the caps, what is used. Anyone else gets only { available: false }
  O->>A: Account, Real money (stocks), switch on, types REAL MONEY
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

- **Who:** exactly one user, the Privy user whose DID is `REAL_MONEY_PRIVY_DID`. A device (Demo) user never is. Every
  real-money route and every lookup of the live broker checks it.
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
- **Home:** real money is never added to the pretend total; the real-money stocks show on their own line.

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
| **Device storage** (built: the phone, or the browser on the web) | `osprey.device.v1`: a device ID, made once, that names the Demo account. `osprey.hints`: whether the ⓘ hints show (Account's Hints switch). Nothing else: money, trades and settings are in Postgres. On the web, Privy's SDK keeps its own login session | App | App (sends the ID to the API as `X-Device-Id`; shows or hides the hints) |
| **Postgres** (built: Postgres 17 in Docker on the dev box; SQLite when the API runs on its own) | Users (Privy or device: limits, pause), accounts, pools and holdings, subscriptions (with each one's settings and the strategy's memory of its position), fee budgets (one per subscription that picked its own), rules and their lots, recurring buys, permissions (pretend), bank links and transfers (pretend), signals, trade intents (one per signal and pool), approvals, fills, catch-ups, the ledger (append-only), inbox, value snapshots, model accounts and their points, platform settings (kill switch, halted strategies), stock orders (each order sent to Alpaca, with Alpaca's status and fill copied back), broker connections (a customer's own Alpaca token, encrypted), sign-ins in progress, stock profiles (the quiz's answers and suggestion, your stock level, when God mode was asked for), and the stock mixes: stock_subscriptions (each run: a stock mix or a stock rule, with mix "rule:<template>"; its money, mode, settings, the strategy's state, loss limit and high), stock_mix_orders (which stock orders a run sent: its book comes from their fills), stock_rebalances (a run's trades, waiting for an OK, being placed or over) stock_tests (Test it first of a mix's or a stock rule's settings, then the result or why it couldn't run) and stock_recurring_buys (a stock or fund bought on a schedule at the market open, and a run waiting for your OK); the owner's real money: real_money_switches (one row per user who has used the switch: on or off, and when it changed; only the owner's row counts; the API turns a row off at start when its user isn't allowed any more) and real_money_recurring (the recurring buys made while real money was on, which buy with real money). Planned: an audit log of signings, price history, Row-Level Security per customer | The App API only: its routes, the trade router, the scheduler, and the engine intake (the engines post signals, model-account status, each customer's decisions, and engine-stocks' decisions and test results to the API; they never touch the database) | The App API only (for the app, the risk checks, the scheduler, the tax export, and the work lists and tests it hands the engines) |
| **API memory** (built) | Live prices (every 15 seconds) and 5-minute candles from Coinbase, refilled at start; each coin's day, week, month and year of prices for the coin page's chart, fetched when asked and kept 1 minute to 6 hours; the per-account locks; Privy's public keys, kept for an hour; from Alpaca: the stock list (12 hours), the market's hours (1 minute), stock quotes (15 seconds), stock charts (1 minute to 6 hours), each stock account's cash and holdings (10 seconds; the owner's real-money account too), and daily bars for engine-stocks (SPY, Test it first's holdings and the stock rules' symbols; each symbol fetched once a New York day, up to about 11 years, kept until the next day) | The API | The API (prices for fills, checks, rules and charts; daily bars for engine-stocks) |
| **Engine memory** (built) | Each engine's model account, its strategy's state and peak value, its bars, the newest work list, and signals and decisions waiting to be sent. engine-stocks: SPY's daily closes for the last few sessions, each stock rule symbol's last 240 daily closes for the last few sessions, which runs it decided lately (by rev), and the one Test it first it is running (with its daily bars) and its answer until the API takes it. Nothing of a customer's is kept only here: a restart starts the model account again at 10,000 pretend USD and fetches the work list again (a test it was running is offered again) | The engine | The engine |
| **Privy** (partly built) | The login, the wallet and its keys; later the auto-trading signer and policy | App (login, test USDC sends; later adding our signer, approvals, cash-outs); later Permissions (the policy) and the Trade router (asks it to sign swaps) | App, API (Privy's public keys, to check logins) |
| **Base blockchain** (testnet) | Each customer's coins. The truth for real balances; Demo trades never touch it | Privy (test USDC sends today; swaps later), later the ramp partners (USDC in) | App (test balances, through the public RPC); later the Trade router, Rules and Chain watcher |
| **Dev box settings** (built: `/opt/osprey/.env`, root only) | The engine and admin tokens, the database password, the public Privy App ID, dev tools on, Osprey's Alpaca paper key and its OAuth app's client ID and secret (added by hand: `deploy/devbox/README.md`), the key that encrypts customers' broker tokens (made by the install); for real money, the owner's live Alpaca key, the owner's Privy DID and the two caps (added by hand) | The box's first start and `deploy/devbox/install.sh` | Docker Compose: Postgres, the API, the engines |
| **Alpaca paper accounts** (built: Osprey's, and each connected customer's own; outside us) | Demo stocks' cash, holdings and orders: the record for stocks. Alpaca's pretend money. Orders come from hand trades, from stock mixes and from stock rules; on Osprey's shared Demo account each run keeps its own book (from its orders' fills), a hand order uses only the free cash and free shares, and a Take profit or Trailing stop rule sells only your own free shares | The API (orders, with Osprey's key or the customer's token) | The API (cash, holdings, order status), for the app and the stock mixes' books |
| **Alpaca live account** (built: the owner's own only; outside us) | The owner's real-money stocks: cash, holdings and orders, the record. Real money. Orders only from the owner's hand trades, mixes, rules and recurring buys made while the switch was on, within the caps | The API (orders, with the owner's live key; only for owner "real" and the owner) | The API (cash, holdings, open buy orders, order status), for the app and the caps |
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
