# Testnet alpha: build spec

The contract for the full early alpha. Every agent building it reads this file first and follows it. It condenses
the product plan (`unconstructed/osprey`, `docs/app/`) to what the alpha needs. Where this file and the plan
differ, this file wins for the alpha. Owner decisions for the alpha (2026-11-30): pretend money at live prices,
a pretend bank, the backend on the AWS dev box, the full build.

**Changed 2026-12-23 (owner: "i want all this pretend shit in my app off") and 2026-12-24 (owner chose "Live first, paper
as an option", then new people on paper first):** log in to use the app. It opens on the person's paper account until they
have a real-money account (their own live Alpaca account connected, or real money turned on once: `realMoney.started` in
GET /me), then always on real money. The owner has two sides, Crypto (the wallet on Base,
section 15) and Stocks (Alpaca); everyone else has Stocks. The **paper account** is separate, and Account switches between the two
(`services/api/src/osprey_api/pretend.py`):

- It is a user of its own, `paper:<did>`, chosen by the header `X-Osprey-Book: paper` with that person's Privy token (no
  login: 403). It has its own cash, strategies, rules, limits, pause, permission, approvals, Activity, inbox and tax file.
- Crypto works at once: 10,000 USD of paper cash, every coin, the 0.3% placeholder fee. Add cash
  (`POST /account/cash`) puts in more at once, counted as money put in, never as a gain; Reset gives 10,000 USD again.
- Stocks need the person's own Alpaca **paper** account (403 `paper_account_needed` until it is connected), never
  Osprey's. Their stock level is copied once, at opening; after that each side keeps its own.
- Real money can't be reached from it, and its numbers never show on the real side.

Where the sections below say pretend money or Demo, read the paper account. The pretend bank, Live, test balances and
developer tools are out of the app; the server refuses the bank (403 `no_bank_here`), and any pretend trade on a person's
own book (403 `pretend_money_off`), unless `PRETEND_MONEY=1` (tests only).

## 1. What "working" means

A tester uses the app like a customer, with pretend money (10,000 USD to start) at live Coinbase prices:

- browses strategy cards (each with its risk level), subscribes on **Auto-trade** or **Approve each trade**, changes a
  strategy's settings, sets up their own mix, builds simple rules, sets up recurring buys;
- gets suggestions from the **NautilusTrader engine**; approves or skips them (Approve), or they fill on their own,
  also while the app is closed (Auto-trade);
- buys and sells by hand; links a **pretend bank**, adds cash and cashes out;
- sets limits, a loss limit that pauses trading, **Pause everything**, and the auto-trading permission;
- sees every trade with a one-line "why", an inbox, and a tax export (CSV);
- on the web, logs in with Privy and sees a real Base Sepolia wallet (address, test balances, receive, send test
  USDC).

**Not in the alpha:** real money, mainnet and real swaps for testers (no real exchange on Base Sepolia), real banks or ramps,
push notifications and login on the phone (both need the phone build), the admin dashboard UI, approved lab
strategies. The one exception is the owner's own real money, owner only and capped (section 15).

**Placeholders are marked in data, not in the app** (owner, 2026-12-05: "don't say that in the damn app"). Every
stand-in strategy, range and risk-level value keeps `placeholder: true` (or its level's `placeholderFields`) in data,
for us and the admin tools; the app no longer shows "Placeholder, not tested by the lab" or "No backtest yet". The
app still never shows a made-up number: a strategy's record is its model account's live record only. Before real
money, cards must say what each strategy's evidence is (the lab's own studies of momentum and dip timing found no
edge).

## 2. Layout and processes

```
apps/mobile/            Expo app (web + Expo Go). Talks to the API only (plus Privy and Base Sepolia on web).
packages/shared/        TS types (src/index.ts, src/api.ts), risk-levels.json, fixtures/ (contract examples)
services/strategies/    osprey_strategies: placeholder decision functions, pure Python, no I/O
services/api/           osprey_api: FastAPI app: accounts, trade router, risk checks, rules, scheduler, bank, ...
services/engine/        osprey_engine: NautilusTrader 2.0.0rc9 nodes, one per crypto strategy and engine-stocks for the stock mixes, send signals and each customer's decisions to the API
compose.yaml            postgres + api + seven engines (engine-<strategy> x6, engine-stocks), for any Linux box; deploy/devbox/ for the AWS box
```

- **One API process** (uvicorn, one worker) holds the HTTP API and the scheduler (a background thread). Money
  changes for one account are serialized by an in-process per-account lock and made in one DB transaction.
- **Engine:** one process per strategy (`python -m osprey_engine --strategy <slug>`), each a Nautilus `LiveNode`
  trading its own sandbox **model account**, posting signals and status to the API over HTTP. Your own mix's engine
  has no model account, and neither has engine-stocks (`--strategy stock-mix`), which decides every stock mix and
  runs Test it first (section 7, Stock mixes): seven engines in all.
- **Database:** PostgreSQL 17 in deployment; SQLite in tests. SQLAlchemy 2.0 ORM, sync sessions. Tables are created
  at startup (`create_all`); no migrations in the alpha (dev data is pretend and may be wiped).
- The API serves the web app's static export at `/` when `WEB_DIST` points to it; the API lives under `/api`.

## 3. Conventions

- **Python:** 3.13, `uv` (one `pyproject.toml` + `uv.lock` per service; `services/strategies` is a path dependency
  of api and engine). FastAPI, SQLAlchemy 2, httpx, PyJWT[crypto], pydantic v2. Checks: `uv run ruff check .`,
  `uv run mypy .` (non-strict, but no errors), `uv run pytest`. Tests never touch the network: prices, candles,
  JWKS and the clock are injected.
- **TypeScript:** the app's existing stack and patterns (`apps/mobile/src`: theme, `components/ui.tsx`, the
  state-based tab shell in `App.tsx`; no Expo Router migration in this build). Checks: `pnpm lint`,
  `pnpm typecheck`, `pnpm test` from the repo root. Add Expo packages with `npx expo install` (SDK 58).
- **Money:** stored as integers: USD in cents, coin quantities in units of 1e-12 (`qty_e12`). Compute with
  `Decimal`; convert at the edges. JSON carries plain numbers: USD with 2 decimals, quantities as floats.
- **Fills** (same as the first on-device Demo): fee 0.3% of the gross (placeholder for Base swap
  costs), rounded half-up to the cent; minimum order 1 USD; a buy spends `usd` and receives
  `(usd - fee) / price` coins (rounded down to 1e-12); a sell of `usd` sells `usd / price` coins, or everything when
  less than 1 cent would be left, and receives `gross - fee`. Price = latest Coinbase price, refused if older than
  90 seconds ("Live prices are offline, so nothing was traded").
- **Time:** UTC everywhere, ISO 8601 in JSON. All code takes `now` from an injectable clock.
- **IDs:** UUID4 strings. **Errors:** HTTP 4xx with `{"error": {"code": "snake_case", "message": "Plain English."}}`.
  Messages are shown to the user as is, so write them for a customer.
- **No secrets in code, logs or the repo.** Tokens come from env (`.env`, git-ignored); `.env.example` lists names.

## 4. Shared data (`packages/shared`)

- `src/index.ts`: existing `COINS`, `CASH`, `TradeCoin`, `Signal`, etc. Keep them.
- `src/api.ts`: the API's request and response types (section 12), exported from the package index.
- `risk-levels.json`: the five levels, read by the API (and served to the app by `GET /api/risk-levels`):

| id | name | coins | minCashPct | maxCoinPct | drawdownBudgetPct | stopLossRequired |
|---|---|---|---|---|---|---|
| `cash-first` | Cash-first | BTC, ETH, USDC | 70 | 20 | 15 | false |
| `steady` | Steady | BTC, ETH, USDC | 20 | 60 | 35 | false |
| `balanced` | Balanced | BTC, ETH, SOL, LINK, USDC | 10 | 70 | 45 | false |
| `bold` | Bold | BTC, ETH, SOL, LINK, AAVE, UNI, AERO, AVAX, USDC | 0 | 70 | 60 | false |
| `explorer` | Explorer | every coin in `COINS` | 0 | 70 | 75 | false |

  Owner-approved values (from the lab's `config/risk_levels.yaml`): Steady's coins, 20, 60, 35; Bold's 60. Every
  other value is a placeholder and listed in that level's `placeholderFields`. Levels are ordered as in the table
  (index = how much risk). Each level also has `forWho` (one plain sentence). Bold's and Explorer's one-coin cap is
  70 (owner, 2026-12-04), so no level is stricter on one coin than a lower one; still a placeholder for the lab.
  `stopLossRequired` is false at every level (owner, 2026-12-05: a strategy's stop-loss is the customer's choice;
  the loss limit is the guard). The lab's file still says true for Balanced and should follow. Nothing reads the
  field: strategies don't enforce it and the app doesn't show it. Rules keep their own required stop-loss
  (section 8).
- `fixtures/api/*.json`: example responses written by the API's tests; a TS test checks they match `api.ts`
  (`satisfies`), so the two halves can't drift.

## 5. Accounts, pools and sleeves

- A **user** is a Privy user (`privy:<did>`) or, without login, a device (`device:<uuid>`). Users hold settings:
  limits, pause state, permission. Customers have no risk level of their own for crypto (owner, 2026-12-05: the
  slider confused more than it helped); every crypto strategy has one. For stocks only, a short quiz sets one
  (decisions 7 and 18; `docs/stocks-plan.md` section 4), kept in its own table, `stock_profiles`. (The
  `users.risk_level` column stays, unused: tables are never migrated.) A user has one **open account**; Reset closes it
  and opens a new one (old rows stay; the ledger is append-only).
- An account starts with 10,000 USD of pretend cash. Its money is split into:
  - the **free pool**: cash and coins the user trades by hand; recurring buys and rules also use it;
  - one **sleeve** per strategy subscription: on subscribe, `allocationUsd` of free cash moves into the sleeve;
    the strategy trades only inside its sleeve; on stop, the sleeve's cash and coins move back to the free pool
    (nothing is sold).
  - **Its money** can change while it runs (crypto strategies, stock mixes, and stock rules that buy): added money
    comes from free cash; only a strategy's own cash comes back out, and nothing is sold. Added money buys toward the
    strategy's latest targets at once (never a sale; the dip buyer keeps it as cash for the next dip); a stock mix
    invests it at its next check; a stock rule keeps it as cash for its next buy, with no new Test it first. Its high
    moves in step, so a fall still counts toward the loss limit.
  - **Auto top-up** (`topups.py`, table `auto_top_ups`; off by default): an amount of free cash every Monday or on the
    1st, at 12:00 UTC. Skipped, with an inbox note, when free cash or a real-money cap doesn't allow it, and skipped
    while paused; never made up. A stock account that can't be read is tried again for a day.
- Hand sells can only sell free-pool coins. Totals shown to the user add every pool.
- **Account value** = all cash + all coins at the latest price. A snapshot of each open account's value is stored
  every 5 minutes and after every trade (for charts and loss limits).

## 6. Trade router and risk checks (the money core)

Every trade, of any source, goes through one function, `osprey_api.trading.router.submit(intent)`:

```
TradeIntent: account_id, pool ("free" | subscription_id), coin, side, usd,
             source: manual | strategy | rule | recurring | dev,
             source_id (subscription, rule or recurring buy), signal_id (optional),
             mode: "now" (manual) | "auto" | "approve", why (one plain-English line),
             price_at_decision (optional), expires_at (optional)
SubmitResult: filled (fill) | pending (approval) | blocked (reason) | dropped (reason)
```

1. **Idempotency:** one trade per (signal_id, pool) and one per (source, source_id, decision key). A unique key in
   the DB makes a repeat a no-op, never a second trade.
2. **Risk checks, in order; any error inside a check blocks the trade (fail closed):**
   - *Platform:* the kill switch is off; the price is fresh (90 s); for signal trades, the price is within the
     user's slippage limit (default 2%) of `price_at_decision`, else dropped ("The price moved too far").
   - *Strategy and risk level:* the strategy isn't halted; inside a sleeve, the coin is allowed by the strategy's
     level (your own mix's from its mix); the free pool (hand trades, rules, recurring buys) may use any coin in
     `COINS` and skips this layer (owner, 2026-12-05); after a buy in a sleeve, the coin's share of the pool
     is at most `maxCoinPct` and cash at least `minCashPct` (buys are cut down to fit, or blocked under 1 USD; sells
     always pass).
   - *User:* not paused (Pause everything, or a loss-limit pause) for anything but hand trades; the subscription or
     rule isn't paused; `usd` within `maxPerTradeUsd` and today's total within `maxPerDayUsd` when the user set
     them (all sources, hand trades included; `null` is no limit and skips the check).
   - *Wallet permission (Auto only):* an active, unexpired permission; for buys, the coin in its `allowedCoins`
     (sells back to cash always pass, so stop-losses can exit); `usd` within its per-trade and per-day caps, if it
     has any. Without one, the trade is blocked and the inbox says how to turn it on.
   - *Fee budget, last:* a sleeve's buy fits its fee budget (section 7: once used up, at most one buy a week). Last,
     so it holds a buy back only when nothing else stops it; a buy the customer approves passes, as the budget
     decided whether to ask.
3. **Mode:** `now` and `auto` fill at once. `approve` creates a pending **approval** (expires at the signal's
   `expiresAt`, or 30 minutes for rules and recurring buys). Approving re-runs every check except the
   permission, then fills; late approvals fail ("This suggestion expired"). Skipping records it. A strategy's buy
   asked for beside its own sells may count on the cash they will free (a swap in a mix all in coins), less the
   fee. Approved before them, it stays pending ("Approve the sale of SOL first: this buy uses the cash it frees.");
   with them skipped and no cash left, it fails and says so.
4. Every outcome writes one ledger entry with the `why` line (blocked and dropped trades too, with the reason), and
   Auto fills, pending approvals, expiries and blocks also write an inbox message. A retry (catch-up, section 7, or
   a recurring buy's retry, section 8) stopped again for the same reason writes nothing new. A strategy's trade that
   is not made says when it catches up ("The strategy catches up when you resume.").

## 7. Strategies and the engine

- `services/strategies` (`osprey_strategies`) holds the five **stand-in** strategies (one per risk level; `placeholder: true`) as pure decision
  functions, and Your own mix (`own_mix.py`, section 7), which stays in the platform when the lab's package arrives. Each module exports `SPEC` (slug, name, level, summary, howItWorks list, risks list, coins, settings)
  and `decide(history, settings, state, now) -> Decision | None`:
  - `history`: per coin, 5-minute bars (start `t` in unix seconds, `open`, `high`, `low`, `close`), oldest first;
  - `state`: a JSON-able dict the function may update (positions, high-water marks, last rotation);
  - `Decision`: `targets` (coin -> share of the sleeve, 0 to 1, cash is the rest) and `reason` (one plain-English
    line, for example "BTC fell 5.2% from its 24-hour high"). `None` = no change.
- Settings are typed (owner, 2026-12-05: "our recommendations but allow user to override with their typed value"):
  each setting has `options` (our quick picks), a `default` (our recommendation) and `min`/`max`; any whole number in
  the range is accepted. A level's limits still cap what is held (`apply_guardrails`). All ranges are
  placeholders. The lineup (thresholds chosen so a tester sees trades within hours, and labeled so):

| slug | level | idea | settings (default) |
|---|---|---|---|
| `cash-first-mix` | Cash-first | the same rule as steady-mix with most of it in cash | cryptoSharePct 5-30 (20), btcSplitPct 0-100 (50), bandPct 5-100 (30) |
| `steady-mix` | Steady | BTC, ETH and cash at a set mix, rebalanced when a coin drifts out of its band | cryptoSharePct 5-80 (40), btcSplitPct 0-100 (60), bandPct 5-100 (30) |
| `dip-buy-btc` | Balanced | buys BTC every time it falls dropPct from its high over the look-back (only prices since its last buy or sell count), the same amount each time, up to 70% of the money (owner, 2026-12-24); sells all of it on a bounce or, when on, a stop-loss, from the average price paid | dropPct 1-50 (3), buySharePct 5-100 (10; each buy), takeProfitPct 2-100 (3), stopLossPct 0 or 2-50 (0 = off, the default: owner, 2026-12-05), lookbackHours 1-2160, 90 days (24; owner, 2026-12-24: any look-back, our pick still shown) |
| `momentum-bold` | Bold | holds the strongest few coins of the lookback, rotates on a schedule; a coin it holds stays until it falls two places below the cut | topK 1-8 (3), lookbackHours 1-168 (72), rotateHours 6-720 (24) |
| `momentum-explorer` | Explorer | the same rule over every coin in `COINS` | topK 1-12 (4), lookbackHours 1-168 (72), rotateHours 6-720 (24) |

  Every subscription also has `lossLimitPct` (typed, 1 to 95, one decimal; `lossLimitOptions` are quick picks in
  steps of 5 up to the level's drawdown budget, and the budget is the default and our recommendation): when the sleeve falls that far below its own peak, the subscription pauses (it doesn't sell).
- **Fees** (owner, 2026-12-06: keep frequent trading from losing the money to fees, without stalling strategies).
  Every exit a strategy or rule sets (take-profit, stop-loss, trailing stop) is at least 2% from the
  buy price: below that, the fees on the buy and the sell (about 0.6%) take most of the move. Momentum switches at
  most every 6 hours, and keeps a coin it holds until the coin falls two places below the cut (out of the top 5 when
  it holds 3). Rebalancers (Steady mix, Your own mix) are unchanged: they trade only the drift. A setting where 0
  turns it off (the dip buyer's stop-loss) has `off: true`. At startup the API raises a subscription's or rule's
  own value below a new lowest to it, like a change the customer made (what it was owed is forgotten), with an
  Activity entry and an inbox message. Each subscription shows its fees in the last 30 days (`fees30dUsd`) beside
  its gain. Step B, the **fee budget**, slows a strategy and never stops it: `feeBudgetPct` (typed, 0.1 to 10, one
  decimal; quick picks 0.5, 1, 2, 5; default and our recommendation 1) of the sleeve's value in any 30 days. Once its
  fees reach it, the strategy buys at most once a week (buys made or asked for at the same moment count once, and an
  ask still waiting for an OK counts as a buy) until they are back under it; sells always pass. A buy it holds back
  is "Not traded" in Activity (`fee_budget`, saying until when, in UTC), with one inbox message per week, and is owed
  (catch-up, below): made in one trade, to the latest target at that day's price, by the retry job once the budget
  allows, with the strategy's next buy if that comes first (the same moment), or at once when the customer raises
  the budget. Stored
  in its own table, `fee_budgets` (no row: the default), as the alpha has no migrations. The subscription shows the
  budget (`feeBudgetUsd`) and, while the week's buy is made, `nextBuyAt`.
  Osprey charges no fee per trade (owner, 2026-12-06): when prices are set, a flat or small yearly fee, so Osprey
  never earns more when customers trade more. Asked of the lab (owner, 2026-12-06): what fees cost each strategy
  over a long test, losing trades included; setting limits and buffers such that at its fastest setting fees take at
  most a third of what it earns before fees; and each strategy's recommended fee budget.
- **The engine** (`services/engine`) runs one Nautilus `LiveNode` per strategy: Coinbase market data (public, no
  keys), the Sandbox execution client as the **model account** (10,000 USD, fee 0.3%), and a Nautilus `Strategy`
  that, on each 5-minute bar, calls the same `decide()` with the default settings, trades the model account to the
  targets, and POSTs a signal to the API for each coin whose target changed. It warms up with recent history
  (Coinbase REST candles) at start, and POSTs model-account status every 5 minutes. The same Nautilus `Strategy`
  also decides for **every customer on their own settings** (owner, 2026-12-05: "wasnt the point to have nautalis
  trade user preferences"): every 5 seconds it fetches its strategy's work list from the API (each such
  subscription's settings and `decide()` state), calls `decide()` for each on the engine's own bars, once per bar
  and again at once when the settings change, and POSTs the decisions. The engine keeps nothing per customer:
  settings and state live in the API's database, so a restart loses nothing. `own-mix` gets an engine too (six
  crypto engines in all), with no model account. A **parity test** replays a
  fixed bar series through Nautilus (`BacktestEngine`, same `Strategy` class) and checks it makes the same
  decisions as calling `decide()` directly, for the model account and for a customer on their own settings. If Nautilus's Coinbase live client cannot work, fall back to feeding
  Coinbase REST bars into the node yourself, keep the same `Strategy` class, and say so in the engine README.
- **Signals** follow `packages/shared` `Signal` (camelCase JSON): `id`, `strategy`, `coin`, `direction`,
  `targetShare`, `reason`, `priceAtDecision`, `createdAt`, `expiresAt` (created + 15 minutes).
- **Who decides for each user:** subscriptions on default settings follow engine signals: the router sizes each
  sleeve to `targetShare` of the sleeve's value (buy or sell the difference; skip under 1 USD). Subscriptions with
  custom settings are decided by the engine too, one by one (above): the API never runs `decide()`. It hands the
  engine the work list (`GET /internal/strategies/{slug}/work`: `id`, `settings`, `state` and a `rev`, a hash of
  settings and state) and takes its decisions (`POST /internal/decisions`): each one saves the new state and, when
  the targets changed, becomes per-subscription signals through the same router and risk checks. A decision counts
  only if its `rev` still matches (so one made from older settings or state is dropped, and the engine decides
  again from the new list), the subscription is still active and on custom settings, and it is under 15 minutes old.
  On subscribe, a default-settings sleeve is brought to the engine's latest targets at once ("Starting position"),
  in the chosen mode; with no model account yet it holds cash until the engine's first signals. A custom-settings
  sleeve starts in cash and gets its starting position from the engine's first decision, within about 10 seconds.
  With no engine running, custom-settings subscriptions and Your own mix do not trade.
  A subscription that leaves the defaults while it holds coins keeps its position: a strategy that tracks one (the
  dip buyer) gets its state from the sleeve, each coin with its average buy price, the share of the money spent and its last buy's time, so turning a stop-loss on
  does not sell and start over. A subscription on the defaults stores today's defaults: at startup the API brings
  those rows up to date, so a default that changes between versions (the dip buyer's stop-loss, 3% to off) never
  leaves the app showing a setting nothing acts on.
- **Catch-up** (owner decision, 2026-11-30: "i agree with making the server retry, trades are important"): a
  subscription's money follows its strategy's latest targets. A trade toward them (a signal, an engine decision on custom settings, the
  starting position) that the system stopped is **owed**, one per sleeve and coin (`catch_ups` table), replaced by
  the strategy's next decision for that coin (an older decision's waiting approval never replaces or clears it) and
  dropped when the subscription's settings change. A newer decision for a coin also cancels the sleeve's older trade
  still waiting for an OK for that coin (owner decision, 2026-11-30), so approving can never trade toward a target
  the strategy has dropped: one waiting trade per strategy and coin, the newest ("Replaced: ..." in Activity). Causes: Pause everything or a loss-limit pause (also a strategy's
  approval that Pause everything cancelled), the subscription's own pause (it still records new targets, without
  trading or Activity), a missing, expired or too-narrow auto-trading permission (coin or cap), live prices offline
  or stale, slippage, a failed check, the platform's kill switch, the strategy halted, the fee budget. It is made at today's prices, through the same sizing as every strategy trade
  (`subscriptions.emit`), in the subscription's mode, once the cause clears: on Resume, a permission grant (or grant
  again), the subscription's resume, a mode change, and a bigger fee budget. A buy the fee budget holds back is
  retried by the same job once the budget allows (within a week; never given up). Passing causes (prices, slippage, a failed check, the kill
  switch, a halted strategy; owner decision, 2026-11-30) are also retried every 5 minutes until done, replaced, or 24 hours have passed (then one inbox note, and it waits for the
  strategy's next change). Never retried: a skipped or expired approval, a stopped subscription, any other block
  (level limits, the customer's own limits). In Approve mode a catch-up asks only for
  coins with no approval already waiting (the others stay owed). Two triggers at once trade once (the account lock, each trigger's own
  signal ids, and sizing to the target, never adding to it). The trade's why line says why it was made then: "Made
  after you resumed trading.", "Made after you turned on the auto-trading permission.", "Made after you turned this
  strategy back on.", "Made after you switched to Auto-trade.", "Retried: live prices are back.", "Retried at
  today's price (it had moved too far before).", "Retried: our check failed the first time.", "Retried: trading is back on.", "Retried: the
  strategy is back on.", "Made after waiting for the fee budget.", "Made after you raised the fee budget.", then its
  own reason.
- Any strategy can be subscribed to at any level, with no extra confirm: the customer has no level of their own (owner, 2026-12-05).
- **Your own mix** (`own-mix`; owner decision, 2026-12-04: "hold this mix" became a strategy the customer sets up):
  any coins we trade and cash, in the shares they pick (owner, 2026-12-05: "all of the custom strategies should allow
  this"): a whole-percent share per coin (`btcPct`, `ethPct`, ... 0-100; 0 leaves the coin out; at least one coin,
  at most 100% in all, the rest is cash; the builder starts on 25% BTC and 15% ETH), and a drift band of 5-100% of a
  coin's share (typed, any whole number, with quick picks like every strategy's settings). The app has one
  Coins box, which opens a list of every coin with its share beside it (stepped by 5 or typed), a bar with what stays
  in cash, and a Done that waits while the shares add up to more than 100%. The customer can **name** it (up to 40
  characters, when they build it or later; table `mix_names`, your own stock mixes too), and the name shows wherever
  the mix does; left empty, it is called Your own mix. Osprey's strategies and mixes keep their names. It trades back to the mix at the start, when the mix changes (a coin taken out is
  sold), and when a coin leaves its band. Mixes saved before any coins (a crypto share split between BTC and ETH) are
  turned into shares once when the API starts (BTC's part rounded to a whole percent; the same coins keep their
  saved state, so the rounding alone trades nothing). A plan's buys are sized after its sells, so a mix all in
  coins can swap one coin for another. It has no model account, no track record and no signals (it is not a
  placeholder of ours); its own engine decides each one like custom settings (`customSettings` is always true).
  Its risk level is the least risky level whose coins and limits the mix fits (Steady for the default 25% BTC,
  15% ETH, 60% cash); a mix that fits no level is refused. Its loss limit is typed like any subscription's (1 to 95; the quick
  picks go up to its level's budget), and a change of level keeps the limit the customer typed. Its trades get its level's limits like any strategy's.
  The old "at most N rebalances a month" and "reset every N days" options are gone.

### Stock mixes

The five Osprey stock mixes and Your own stock mix, on Alpaca paper (`docs/stocks-plan.md` section 6, Built in step 4;
the flows in `docs/architecture.md`). They do not use the crypto trade router: `services/api/.../stockmix.py` keeps
the runs and places their orders through the same `stocks.send` as hand orders.

- **Books on a paper account:** a run (`stock_subscriptions`) stores no balances. Its book is its allocation, less
  its buys, plus its sells (the fills of its own orders, linked in `stock_mix_orders`), plus trims when the account
  holds fewer shares than the runs' books (shares traded outside Osprey; checked every 5 minutes). So many runs and
  Demo customers share one paper account, and the broker's record wins. A hand order spends only the **free cash**
  (the account's cash less every running mix's cash and every buy not filled yet) and sells only **free shares**
  (the account's shares less those in mixes and in hand sells not final yet). Whatever checks and spends one account's cash or shares holds that account's lock.
- **Work and decisions, once a session:** every 5 seconds engine-stocks fetches
  `GET /internal/strategies/stock-mix/work`: inside the trading window, each active run not yet decided this session
  and with no rebalance open, with its `settings`, `state`, `asOf` (the weekday before today), `book` (weights and
  value at the last close) and a `rev` (a hash of settings, state, book and asOf). It calls `stock_mix.decide()` once
  for each run and rev, with SPY's daily closes up to asOf (`GET /internal/stocks/daily`), and posts one decision for
  every run to `POST /internal/decisions` (the crypto body; `targets: null` keeps only the state). The API drops a
  decision whose rev no longer matches, made outside the window, or over 15 minutes old; otherwise it saves the
  state, marks the run done for the session, and turns new targets into a rebalance (`stock_rebalances`).
- **The window and approvals:** from 10:00 New York time until 15 minutes before Alpaca's next close, while the
  market is open (placeholders). A rebalance's trades are planned at live prices: sells by shares, then buys in
  dollars once every sell is final, sized to the cash there is; under 1 USD is left out. Approve each trade (the only
  mode on Training wheels) waits on Home and expires at the window's end, and approving plans the trades again.
  Auto-trade (Standard or God mode, with the auto-trading permission and its caps) places them at once. Each trade
  passes the kill switch, a halted mix, Pause everything, the run's own pause, your access on buys and your own
  limits; Training wheels' 50% cap and one trade a day are for hand orders only. A job every 15 seconds moves
  rebalances along; one every 5 minutes pauses a run that fell past its loss limit from its high (nothing is sold).
- **Test it first** (your own stock mixes only): `POST /stocks/tests` stores a test (`stock_tests`); engine-stocks
  claims it (`POST /internal/stocks/tests/claim`), runs it in a Nautilus `BacktestEngine` on the API's daily bars,
  and posts the result or the reason it couldn't run (`POST /internal/stocks/tests/{id}`). It is hypothetical: at
  most 10 years, placeholder costs, fills at the next open. Your own stock mix starts only with a finished test (done
  or failed) of the same settings.
- **Placeholders live in data** (`placeholder: true` on each Osprey mix), never in the app's wording, and the app
  shows no history figure for an Osprey mix.

### Stock rules

Buy the dip, Price drop, Buy at a price, Take profit and Trailing stop for stocks, checked once a day on daily closes
(`docs/stocks-plan.md` section 7, Built in step 5; the flows in `docs/architecture.md`). The decisions are
`services/strategies/.../stock_rules.py`, run by engine-stocks live and in Test it first; `services/api/.../stockrules.py`
keeps the rules and reuses the stock mixes' work list, rebalances, window, approvals and sending in `stockmix.py`.

- **Rules are runs:** a rule is a `stock_subscriptions` row with mix `"rule:<template>"` and settings `{template,
  symbols, params, name, since}`. No new table or column. `/stocks/subscriptions` never shows or changes a rule, and
  `/stocks/rules` never a mix. At most 20 live rules a customer, 1 to 10 symbols a rule.
- **Books:** a rule that buys keeps a book like a mix (at least 100 USD of free stock cash, kept under the account's
  lock); it buys only with its book's cash and sells only its book's shares. Take profit and Trailing stop keep no
  money (`allocation_cents` 0, an empty book): they sell only **yours**, the free shares (held less every book's and
  every waiting hand sell), and on Osprey's shared Demo account never more than your net shares from your own orders
  outside running books, less your own waiting sells. What you paid is first in, first out over those orders (on your
  own account, only orders since you connected it, and never below Alpaca's average price; on Demo, none once the
  rule has seen a split there). Their sales count as your own orders
  (`hand_orders()`), so a hand trade in that holding the same day meets Training wheels' one trade a day; no rule
  trade is itself held to Training wheels' 50% cap or one trade a day, like a mix's (owner, 2026-12-15).
- **Work and decisions:** the same work list, once a session, adds rule items `{kind: "rule", id, rev, asOf, rule,
  state, facts}`: for a rule that buys, its book's cash and shares and its own fills; for a sell-only rule, its fills
  and yours (the paper account read once per account; a rule whose account can't be read waits). A rule made while
  the market is open is first listed the next session (its `last_session` is set to today when it is made), so it
  never decides on a close from before it was made. engine-stocks
  fetches each symbol's last 240 daily closes up to asOf and posts `actions` instead of `targets`: a buy `{symbol,
  usd, ref}`, a book sell `{symbol, qty, lots}`, a sell-only sale `{symbol, pct}`, each with a label and a why. The API
  drops a decision with the wrong rev and leaves out an action that doesn't fit (a symbol the rule doesn't watch, a
  second action for one symbol, lots that aren't open). The actions become one rebalance, sells first; approving
  never plans it again, and each leg is sized when it is sent: a book sell at most the shares of its lots and of the
  book, a buy at most the rule's cash, a sell-only sale its percent of yours then.
- **Lots:** never stored. Each filled buy is a lot (shares, fill price, New York day of its order); a sell closes the
  lots it names, oldest first, and a part fill leaves the rest open. A lot is sold after a close its stop-loss (2 to
  50%, required) below its price, or its optional take-profit (2 to 100%) above it. Buy the dip measures from the
  average paid a share and sells all its lots of a symbol at once (owner, 2026-12-24); a sale at a loss ends its
  buying in that dip.
- **Splits:** each look keeps the close it saw; a close 20% or more away from it the next time is a split, recorded in
  the rule's state. Lots bought before it, and Buy at a price's price, are multiplied by its ratio. Books' share
  counts don't follow, and Take profit stops selling that symbol (what you paid is in the old prices).
- **Test it first:** `POST /stocks/rules/tests` with the rule's settings and money (`stock_tests`, kind rule; the same
  claim and result endpoints as the mixes, one test in flight a customer). The same `decide()` runs once a day in a
  Nautilus backtest, with the rule's money (sell-only: 10,000 USD of its shares bought at the start), fills at the
  next open and placeholder costs, against SPY. A rule starts only with a finished test (done or failed) of exactly
  its settings and money.
- **Controls:** Pause, Resume, Auto-trade or Approve each trade, money in or out and auto top-up
  (`PATCH /stocks/rules/{id}`), and Delete (nothing is sold). Pause everything, the kill switch and
  `halted:rule:<template>` stop its looks and its stop-loss sales.
- **Placeholders live in data** (`placeholder: true` on each template: every range and default, the window, the 20%
  split move), never in the app's wording.

## 8. Rules and recurring buys (the free pool)

- **Recurring buys:** coin, usd, every `hour | day | week | month` (week: weekday; day/week/month: hour UTC).
  Runs when due, in its mode. "Your recurring buy: $25 of BTC every Friday." A run due while trading is paused is
  skipped, not made up (a pause means stop). A run stopped by a passing cause (live prices offline or stale, a failed
  check, the kill switch) is retried every 5 minutes until it is made or the next run is due ("Retried: live prices are back. Your
  recurring buy: ...").
- **Rule templates** (simple mode; a stop-loss is required on every rule that buys, and every exit is at least 2%
  from the buy price: `stopLossPct` 2 to 50, `takeProfitPct` 2 to 100, `risePct` 2 to 500, `trailPct` 2 to 50;
  section 7, Fees). `GET /rules/templates` says of each whether it `buys` and whether it takes one coin
  (`oneCoin`). Every setting is typed, like a strategy's: the app shows a few quick picks, our starting value
  (`default`) as the recommendation, and a field for any value in `min`..`max` (one decimal for percents; `whole`
  settings take whole numbers). A rule has one or more
  `coins` (owner, 2026-12-05: "any coin(s) they want"); each coin is watched on its own with the same settings, as
  if it had its own rule: its own dip, buys, cap or count, lots, and waiting approval. One trade per coin per check.
  - `buy_the_dip`: when a coin falls `dropPct` from its high over `lookbackDays`, buy `buyPctOfCash`% of free
    cash; buy again at each further `furtherDropPct` fall; stop when `maxPctOfCash`% of the cash there was when its
    dip began is used. The dip resets when the price makes a new high, and a stop-loss ends its buying until
    then. With several coins the cap is per coin, so
    several dips at once can use more than `maxPctOfCash`% in all (the builder says so; owner, 2026-12-06: "keep it
    per coin").
  - `price_drop`: buy `usd` of a coin when it falls `dropPct` within `windowHours`; at most `maxRunsPer30d` times
    per coin.
  - `buy_at_price` (one coin): buy `usd` of it once, when its price is `price` (USD, up to six decimals) or lower;
    a stop-loss and an optional take-profit on the lot, like the others. Changing its coin or price arms it again
    and cancels an ask still waiting at the old one.
    The builder offers 5%, 10% and 20% below the live price, or any price typed; one at or above the live price
    buys at the next check.
  - `take_profit` (sells only): sell `sellPct`% of what the free pool holds of a coin when the price is `risePct`
    above what was paid, and again at each further `risePct` rise above the price it last sold at. "What was paid"
    is the free pool's own average cost of the coin it still holds, oldest bought sold first, fees in (as in the tax
    export, section 10); a stopped strategy's coins count at what the strategy paid, from when they moved there.
    A strategy's own coins never count.
  - `trailing_stop` (sells only): sell all the free pool holds of a coin when the price falls `trailPct` from its
    highest since the free pool began holding it (since the rule was made, if later; the API keeps about 7 days of
    5-minute candles, and the rule keeps the high it has seen). Once the free pool has held none (a sale left under
    $1), a new buy starts a new high, also while the rule was paused or the coin off it. Approved later, it sells all
    there is then.
  - Rules that only sell sell what the free pool holds of a coin, whoever bought it there (by hand or a rule), and
    open no lots; in Auto-trade they need the permission but none of their coins in it. Held under $1, they wait.
  - A coin taken off a rule keeps its open lots' stop-loss (and take-profit) until they are sold.
  - Each buy opens a **lot** for the rule. A lot is sold when the price falls `stopLossPct` below its buy price
    (and, if set, rises `takeProfitPct` above it). Buy the dip has one sell point per coin instead (owner,
    2026-12-24): both are measured from the average paid for its open lots of the coin, and they are sold together.
    Rules sell only their own lots, capped by what the free pool still holds.
## 9. Customer controls

- **Limits:** `maxPerTradeUsd` and `maxPerDayUsd` are the customer's own and optional: `null` is no limit, the
  default for every new and reset account (owner decision, 2026-11-30: "we should not limit the
  amount of money anyone wants to trade"). The customer can set either or both and remove them again; when both are
  set, per trade is at most per day. `slippagePct` (default 2) stays: it protects the price, not the amount.
- **Loss limits:** daily, weekly and monthly (owner, 2026-12-24; the monthly one has its own table,
  `monthly_loss_limits`), in % of the account's value at the start of the UTC day, ISO week or calendar month (default
  off; typed, 0.5 to 95, one decimal; the app suggests a set for the level of the riskiest strategy the customer runs, Steady's
  when none (owner, 2026-12-05): 2/4/8, 4/8/16, 6/12/24, 8/16/32 and 10/20/40 from Cash-first to Explorer. Those are our starting numbers, not measured. Asked of the lab (owner,
  2026-12-05): for each level's limits, how far an account falls in a day and in a week in its simulations, so
  each suggestion can be set where it trips on a bad stretch and not on an ordinary one. Also asked (owner,
  2026-12-05, "yes"): the dip buyer's fall to buy (`dropPct`, 3% today). Crypto can swing by double digits in a day,
  so 3% may buy early and then hold all the way down; the lab is to measure which fall size (and stop-loss, if any)
  holds up on such days, and the default follows its answer). When hit: pause everything automatic (strategies, rules, recurring buys), inbox + ledger; it doesn't sell. Every pause and loss limit says so in the app in plain words (owner, 2026-12-05): it stops trading, you still hold your coins, and they keep rising and falling with prices. The user resumes by hand; strategies then catch up (section 7).
- **Pause everything:** stops all automatic trading, cancels pending approvals and revokes the permission.
  Resume turns trading back on; the permission must be granted again. Strategies catch up to their latest targets
  at today's prices (section 7: Auto ones once the permission is granted again); recurring buys missed while paused
  are not made up.
- **Auto-trading permission** (pretend version of Privy's signer and policy): grant with a plain-English screen and
  Face ID on the phone (a confirm on web): swaps only, `allowedCoins` = every coin in `COINS` (owner, 2026-12-05; set at grant, so an Auto subscribe does one
  confirm and one grant, then subscribes, and the starting position fills at once; a permission granted before then
  covers fewer coins, and granting again covers them all and lets what it had blocked catch up), optional per-trade and per-day caps (`null` is no cap, the default, also when the
  user set limits: those are checked on every trade anyway; a cap is never above them: a higher one becomes the
  limit), money can never leave the wallet,
  expires in 90 days. Revoke any time. Inbox reminder 7 days before expiry.

## 10. Pretend bank, ledger, inbox, tax export

- **Bank:** link a pretend bank (pick a name, last 4 digits made up), unlink. Deposit and withdraw by "ACH": a
  transfer is pending for `PRETEND_ACH_SECONDS` (default 20), then completes (cash added, or already taken out at
  request). Also "Add cash with a card (pretend)": instant. At most 10,000,000 USD per transfer, a typo check like every amount (owner,
  2026-11-30: no limits on amounts). Withdrawals need free
  cash. The screens say plainly that real ones come later through Coinbase or MoonPay.
- **Ledger (Activity):** append-only (no update or delete code path; a test proves it). Kinds: `trade`, `blocked`,
  `dropped`, `approval_created`, `approval_approved`, `approval_skipped`, `approval_expired`, `cash_in`, `cash_out`,
  `subscription_started`, `subscription_changed`, `subscription_stopped`, `rule_changed`,
  `permission_granted`, `permission_revoked`, `permission_expired`, `paused`, `resumed`, `limits_changed`,
  `level_changed` (crypto: older entries only; stocks: the quiz, retakes and stock level picks), `stock_order`,
  `stock_buy`, `stock_sell`, `broker_connected`, `broker_disconnected`, `god_mode` (asked for, cancelled, turned off;
  stocks; see `docs/stocks-plan.md`), `account_reset`. Every entry has a title, a detail line and, for trades, the `why`.
- **Inbox:** in-app messages (no push in the alpha) for Auto fills, approvals waiting and expired, blocks, limit
  hits, pauses, permission expiry, completed transfers, halted strategies.
- **Tax export:** `GET /api/tax-export.csv`: every fill with date, coin, side, quantity, price, gross, fee,
  cost basis and gain on sells (FIFO per coin, across pools), source and why. First line says it's pretend money.

## 11. Auth, scheduler, config

- **Auth:** `Authorization: Bearer <Privy access token>` is verified (ES256) against Privy's JWKS
  (`https://auth.privy.io/api/v1/apps/<PRIVY_APP_ID>/jwks.json`, cached), issuer `privy.io`, audience the app ID.
  Without it, `X-Device-Id: <uuid>` identifies a device user (pretend money only, so this is acceptable for the
  alpha). Neither: 401.
- **Internal** (`/api/internal/*`, the engine): `Authorization: Bearer <ENGINE_TOKEN>`. **Admin**
  (`/api/admin/*`): `Bearer <ADMIN_TOKEN>`. Unset token = endpoint refused. **Dev tools** (`/api/dev/*`, and
  `devTools: true` in `/api/me`) only when `DEV_TOOLS=1`.
- **Scheduler jobs** (each callable directly with a `now` in tests): prices every 15 s; candles every 5 min;
  catch-up and recurring-buy retries, rules, value snapshots and loss
  limits every 5 min (rules every minute); recurring buys, approval expiry, bank transfers and permission expiry every
  30 s.
- **Env:** `DATABASE_URL`, `PRIVY_APP_ID`, `ENGINE_TOKEN`, `ADMIN_TOKEN`, `DEV_TOOLS`, `ALLOWED_ORIGINS` (CORS for
  the Expo dev server), `WEB_DIST`, `PRETEND_ACH_SECONDS`, `PRETEND_MONEY` (0; 1 puts pretend money back on people's own books, for tests); engine: `API_URL`, `ENGINE_TOKEN`, `STRATEGY`.

## 12. API

Types (`packages/shared/src/api.ts`; `Usd` = number of dollars, `Iso` = ISO string):

```ts
type Me = { userKey: string; kind: 'privy' | 'device'; email: string | null; accountId: string;
  limits: Limits; pause: PauseState; devTools: boolean };
type Limits = { maxPerTradeUsd: Usd | null; maxPerDayUsd: Usd | null; slippagePct: number;  // null: no limit
  dailyLossLimitPct: number | null; weeklyLossLimitPct: number | null;
  monthlyLossLimitPct: number | null };
type PauseState = { paused: boolean; reason: 'user' | 'daily_loss_limit' | 'weekly_loss_limit' | 'monthly_loss_limit' | null; since: Iso | null };
type Pool = { cash: Usd; qty: Partial<Record<TradeCoin, number>> };
type Sleeve = Pool & { subscriptionId: string; strategy: string; name: string; allocationUsd: Usd; valueUsd: Usd | null };
type Account = { id: string; startedAt: Iso; startUsd: Usd; free: Pool; sleeves: Sleeve[];
  totalValueUsd: Usd | null; dayChangeUsd: Usd | null; dayStartUsd: Usd | null; pnlUsd: Usd | null;
  pendingCashOutUsd: Usd; tradedTodayUsd: Usd;  // dayStartUsd: base of today's change and the daily loss limit
  holdings: Holding[] };                       // every pool combined, biggest first
type Fill = { id: string; at: Iso; coin: TradeCoin; side: 'buy' | 'sell'; qty: number; price: number;
  usd: Usd; fee: Usd; source: Source; why: string; subscriptionId: string | null; ruleId: string | null };
type Source = 'manual' | 'strategy' | 'rule' | 'recurring' | 'dev';
type ActivityEntry = { id: string; at: Iso; kind: ActivityKind; title: string; detail: string;
  why: string | null; fill: Fill | null; amountUsd: Usd | null };
type Strategy = { slug: string; name: string; level: RiskLevelId; summary: string; howItWorks: string[];
  risks: string[]; coins: TradeCoin[]; placeholder: boolean; own: boolean; halted: boolean; settings: StrategySetting[];
  lossLimitOptions: number[]; modelAccount: ModelAccount | null };
type StrategySetting = { key: string; label: string; help: string; unit: '%' | 'hours' | 'coins' | '';
  options: number[]; default: number; min: number; max: number; off?: boolean };  // options: quick picks;
  // default: recommended; off: 0 also accepted, it turns the setting off
type ModelAccount = { startedAt: Iso; startUsd: Usd; valueUsd: Usd; returnPct: number; maxDrawdownPct: number;
  targets: Partial<Record<TradeCoin, number>>; updatedAt: Iso; series: { t: number; v: Usd }[] };
type Subscription = { id: string; strategy: string; name: string; mode: 'auto' | 'approve'; allocationUsd: Usd;
  settings: Record<string, number>; customSettings: boolean; lossLimitPct: number;
  status: 'active' | 'paused'; pausedReason: string | null; createdAt: Iso; fees30dUsd: Usd;
  feeBudgetPct: number; feeBudgetUsd: Usd; nextBuyAt: Iso | null;
  autoTopUp: { usd: Usd; every: 'week' | 'month'; nextAt: Iso } | null; sleeve: Sleeve };
type Approval = { id: string; createdAt: Iso; expiresAt: Iso; source: Source; sourceName: string;
  coin: TradeCoin; side: 'buy' | 'sell'; usd: Usd; priceAtDecision: number | null; why: string;
  status: 'pending' | 'approved' | 'skipped' | 'expired' | 'failed'; subscriptionId: string | null; ruleId: string | null };
type Rule = { id: string; template: 'buy_the_dip' | 'price_drop' | 'buy_at_price' | 'take_profit' | 'trailing_stop';
  name: string; params: Record<string, number | string>;
  mode: 'auto' | 'approve'; status: 'active' | 'paused'; createdAt: Iso;
  lots: { coin: TradeCoin; qty: number; buyPrice: number; at: Iso }[]; lastRunAt: Iso | null };
type RecurringBuy = { id: string; coin: TradeCoin; usd: Usd; every: 'hour' | 'day' | 'week' | 'month';
  weekday: number | null; hourUtc: number | null; mode: 'auto' | 'approve'; status: 'active' | 'paused'; nextRunAt: Iso };
type Permission = { status: 'none' | 'active' | 'revoked' | 'expired'; allowedCoins: Coin[];
  maxPerTradeUsd: Usd | null; maxPerDayUsd: Usd | null;  // null: no cap
  grantedAt: Iso | null; expiresAt: Iso | null; usedTodayUsd: Usd };
type Bank = { linked: { name: string; last4: string; linkedAt: Iso } | null; transfers: Transfer[] };
type Transfer = { id: string; kind: 'deposit' | 'withdrawal' | 'card'; usd: Usd; status: 'pending' | 'completed';
  createdAt: Iso; completesAt: Iso; completedAt: Iso | null };
type InboxMessage = { id: string; at: Iso; kind: string; title: string; body: string; read: boolean };
type RiskLevel = { id: RiskLevelId; name: string; forWho: string; coins: Coin[]; minCashPct: number;
  maxCoinPct: number; drawdownBudgetPct: number; stopLossRequired: boolean; placeholderFields: string[] };
```

Endpoints (all under `/api`, JSON; lists newest first, `?limit=&before=` paging where long, `before` = the `id` of
the last item you have):

| Method and path | Body | Returns |
|---|---|---|
| `GET /health` | | `{ ok, pricesUpdatedAt }` |
| `GET /me` | | `Me` |
| `PUT /me/limits` | `Partial<Limits>` | `Me` (`null` removes a trade or day limit) |
| `POST /me/pause` · `POST /me/resume` | | `Me` (resume: strategies catch up, section 7) |
| `GET /risk-levels` | | `RiskLevel[]` |
| `GET /prices` | | `{ quotes: Partial<Record<TradeCoin, Quote>>, updatedAt, stale }` |
| `GET /prices/{coin}/history?range=1d\|1w\|1m\|1y` | | `PriceHistory`: closing prices, oldest first, the live price last (Coinbase's 5-minute, hourly, 6-hourly or daily candles; kept 1 minute, 10 minutes, 30 minutes or 6 hours; when Coinbase fails, what was kept, else 503 `history_unavailable`) |
| `GET /account` · `POST /account/reset` | | `Account` |
| `POST /account/cash` (paper accounts) | `{usd}` | `Account`; the cash is there at once |
| `GET /account/history?range=1d\|1w\|1m\|all` | | `{ t: number, v: Usd }[]` |
| `POST /trades` | `{ coin, side, usd, all? }` | `{ fill, account }` (hand trade, free pool; `all: true` on a sell sells everything held, valued at the server's price) |
| `GET /activity` | | `ActivityEntry[]` |
| `GET /strategies` · `GET /strategies/{slug}` | | `Strategy[]` · `Strategy` |
| `GET /subscriptions` · `POST /subscriptions` | `{ strategy, allocationUsd, mode, settings?, lossLimitPct?, feeBudgetPct?, name? }` (name: your own mix only) | `Subscription[]` · `Subscription` |
| `PATCH /subscriptions/{id}` | `{ mode?, settings?, allocationUsd?, lossLimitPct?, feeBudgetPct?, status?, name? (your own mix only, empty takes it off), autoTopUp?: { usd, every: week, month } or null (off) }` | `Subscription` (back to `active`, a new mode or a bigger fee budget: it catches up, section 7) |
| `DELETE /subscriptions/{id}` | | `{ ok }` (sleeve back to the free pool) |
| `GET /approvals?status=pending` | | `Approval[]` |
| `POST /approvals/{id}/approve` · `/skip` | | `{ approval, fill \| null }` (an approve that fails or is late is a 400 error with the reason; the approval is saved as failed or expired) |
| `GET /rules` · `POST /rules` · `PATCH /rules/{id}` · `DELETE /rules/{id}` | `{ template, name?, coins, params, mode }` | `Rule[]` · `Rule` |
| `GET /recurring` · `POST` · `PATCH /recurring/{id}` · `DELETE` | `{ coin, usd, every, weekday?, hourUtc?, mode }` | `RecurringBuy[]` · `RecurringBuy` |
| `GET /permission` · `POST /permission/grant` · `POST /permission/revoke` | `{ maxPerTradeUsd?, maxPerDayUsd? }` (caps left out or `null`: no cap; it covers every coin) | `Permission` (a grant also lets strategies catch up, section 7) |
| `GET /bank` · `POST /bank/link` · `DELETE /bank/link` | `{ name, last4 }` | `Bank` |
| `POST /bank/deposit` · `/withdraw` · `/card` | `{ usd }` | `Bank` |
| `GET /inbox` · `POST /inbox/{id}/read` · `POST /inbox/read-all` | | `InboxMessage[]` |
| `GET /tax-export.csv` | | CSV |
| `POST /internal/signals` | `{ signals: Signal[] }` | `{ accepted, duplicates }` |
| `POST /internal/model-accounts/{slug}` | `{ startedAt, startUsd, valueUsd, maxDrawdownPct, targets, at }` | `{ ok }` |
| `GET /internal/strategies/{slug}/work` | | `{ subscriptions: [{ id, settings, state, rev }] }` (active, on custom settings, account open) |
| `POST /internal/decisions` | `{ decisions: [{ subscriptionId, rev, state, targets?, reason?, at }] }` (at most 500) | `{ applied, dropped }` |
| `POST /admin/kill-switch` · `/admin/strategies/{slug}/halt` | `{ on }` · `{ halted }` | `{ ok }` |
| `POST /dev/test-signal` | `{ strategy, coin, targetShare, reason? }` | `{ accepted }` (as if from the engine, for the caller's own subscriptions only) |
| `POST /dev/finish-transfers` | | `Bank` |

The stock endpoints (`/stocks/*`, `/brokers/*`) are not listed here. The risk quiz, stock level and God mode ones are
in `docs/stocks-plan.md` section 4, the stock mixes' in section 6; the code is in `services/api/src/osprey_api/routes/`
(`stocks.py`, `brokers.py`, `stock_levels.py`, `stockmixes.py`).

## 13. The app (phase 2)

Five tabs, each with a simple in-tab stack (push and back) built on the existing shell; Demo uses the API, Live
shows the Privy wallet (web).

- **Home:** total value, today's change, the holdings orrery, holdings with a Crypto / Cash switch (owner,
  2026-12-05: the picture shows the coins, or the cash in each pool, free cash first; the other total sits in a
  bubble that switches too), approvals waiting (real `SignalCard`s, and a stock mix's
  rebalance as a `RebalanceCard`: approve or skip, Face ID on the phone), active strategies, rules and recurring buys with their mode, guardrails (limits, lost
  today), inbox badge.
- **Strategies:** first **Running**, one list of what trades for you in every account (strategies, stock mixes, rules,
  recurring buys), each with its account's name; it is the same whichever account the app shows, a row opens in its own,
  and Auto / Approve changes there. Then a Crypto / Stocks switch (stocks: the quiz, your stock level, the five Osprey
  stock mixes, and Your own stock mix with Test it first; `docs/stocks-plan.md`). For
  crypto: a level filter (All levels at first) and "What levels mean" (the five side by side, read only),
  honest cards (its level, summary, risks, the model account's live record, a bar of what it holds), detail with how it works, settings (our picks or a typed value, with the bar redrawn; the loss limit and fee budget sit with them), allocation, mode, subscribe. **One page** (owner, 2026-12-26, replacing the two pages of 2026-12-05): a strategy or stock mix is set up and started on its own page. Only the amount has to be typed: the settings start at our recommendations, Approve each trade and the level's loss limit; a summary to confirm comes up before anything moves. **Run it in** (owner, 2026-12-26) comes first on the form of a
  crypto strategy, rule or recurring buy with real money: Osprey wallet (theirs on Base) or their own Coinbase, each with its free
  cash or why it can't (crypto off there, a coin it doesn't trade); picking one opens the same form there with what was
  typed, and the button names it ("Start in Coinbase"). The same strategy can run in both, each with its own money.
  Stocks run in the one stock account. While you run one, its page shows yours, and "Start another one" for a crypto strategy; manage a
  subscription (its money: add, take out, auto top-up; settings, mode, pause, stop); your own mix (one page: how much, its name, coins and shares, its level, limits and how it trades, then a summary to confirm); the rule builder (two templates, one or more coins, stop-loss required) and
  your rules.
- **Trade:** buy and sell (today's screen); a coin's page with its price chart (1D, 1W, 1M, 1Y on the dark display; touch and drag to read a price, with its time and change since the range opened; the range's high and low), recurring buys, a link to your own mix, add cash and cash out (pretend bank link, ACH, card).
- **Hints** (owner, 2026-12-05): an ⓘ beside most section titles opens a few plain sentences on a glass tile
  (Apple's Liquid Glass on iPhones that have it, a frosted tile everywhere else). Account's **Hints** switch turns
  them all off; it is kept on the device (`osprey.hints`), not on the server.
- **Activity:** every ledger entry with its why, filters (trades, cash, approvals, controls), fill details. Demo
  trades say "Pretend trade, no blockchain record".
- **Account:** one page, the same whichever side (Crypto or Stocks) the rest of the app shows (owner, 2026-12-26).
  Top to bottom: **Your accounts**, with one total. One row per account, tagged **Crypto** or **Stocks** for what
  Osprey trades there now (owner, 2026-12-26): **Osprey** (the Osprey wallet, on Base, and the stock account, at Alpaca,
  as one), then each account the customer connected (Coinbase and others), then Add an account ("I already have one" or
  "I need a new one"). Each opens its own page, laid out alike: what is in it (cash, invested), Deposit and Withdraw (on
  Osprey they ask crypto or stocks; at a broker they open its own site; the paper account has Add cash), what you own,
  its history (deposits, withdrawals, trades, dividends), then its settings. Osprey's page opens Crypto and Stocks, each
  with its own switch and caps; a connected account has a Crypto switch and a Stocks switch (turning stocks on there
  moves them from Osprey, after typing REAL MONEY) and Disconnect. Alpaca is named only where it matters: signing in,
  moving money, and one line on Osprey's page that says it holds the stocks. Then **Trading**, one Pause everything / Resume for both sides; settings (limits, crypto loss limits, stock risk
  level with the access tiers and God mode, auto-trading permission, hints); inbox and crypto tax export; login; the paper
  account (open, reset, or back to real money). Limits, loss limits, permission and inbox are kept per side: with
  both sides on real money, their page has a Crypto / Stocks switch.
- API base URL: `EXPO_PUBLIC_API_URL`, else on web the same origin's `/api` (or `http://localhost:8000/api` from
  the Expo dev server on port 8081). Device id: a UUID kept in AsyncStorage. On web when logged in, send the Privy
  access token too. If the API can't be reached, say so plainly and offer Retry.

## 14. Running and deploying (phase 3)

- Local: `compose.yaml` (postgres, api with the web build, the seven engines) or each service with `uv run`.
- AWS dev box (`infra/README.md`, no inbound ports): the API and engines run in Docker on the box next to its
  Postgres; the tester reaches the web app with an SSM port forward (`localhost:8000`, listed in Privy's allowed
  domains); for the phone, a free Cloudflare quick tunnel and `EXPO_PUBLIC_API_URL`. Tokens are generated on the
  box into `/opt/osprey/.env`, never in the repo. Memory budget: the box has 2 GB plus 2 GB swap.

## 15. Real money (owner only)

The owner (owner, 2026-12-16) may use real money. Invited customers may use real money for stocks
(`REAL_MONEY_INVITED_DIDS`) and, once the owner sets `REAL_MONEY_CRYPTO_INVITED_DIDS` (unset today), for crypto. The
owner's own is allowed only for the Privy user whose DID is `REAL_MONEY_PRIVY_DID`, on the web through the box's port
forward (the public address too if the owner is on the invite list; `infra/PROD.md`). Every cap is in `/opt/osprey/.env`; the app can't raise one. Setup:
`deploy/devbox/README.md`; the runbook: `docs/real-money-crypto.md`.

- **Stocks:** the owner's own live Alpaca account behind a switch typed REAL MONEY (`realmoney.py`), capped by
  `REAL_MONEY_MAX_TRADE_USD` (100) and `REAL_MONEY_MAX_TOTAL_USD` (500). The app's Stocks side.
- **Crypto in their own Coinbase** (the owner only): one more real book, the user `coinbase:<did>` (kind `coinbase`,
  header `X-Osprey-Book: coinbase`), on the same routes. `GET /api/real-money` there says `venue: "coinbase"` with no
  wallet and no signer; `POST /api/real-money/crypto` turns it on (typed REAL MONEY; 409 `not_connected` or
  `coinbase_not_ready`). `/me` has `realMoney.coinbase`: they may use it and have connected Coinbase. Any coin Coinbase
  lists in dollars. How it trades: [architecture.md](architecture.md#connecting-your-own-broker-through-snaptrade-built-the-owner-only-until-snaptrade_forall).
- **Crypto:** a separate real book: the user `real:<did>` (kind `real`), its own account starting at $0 (never
  pretend cash, never reset), chosen by the header `X-Osprey-Book: real`, which the app sends only on its Crypto
  side and only to `main.REAL_ROUTES`; any other route refuses it (403 `not_on_real_money`). The switch is typed REAL
  MONEY too, turns on only when the online check passes, and is turned off by the owner, the admin
  (`POST /api/admin/real-money/crypto/off`; never on), the hourly health check, or a start without its settings.
  - Coins: BTC as cbBTC, ETH as WETH, USDC as cash, on Base mainnet (chain 8453), in the owner's own Privy wallet.
    Strategies, rules and recurring buys whose coins aren't all of these can't run on the real book (400
    `coin_not_real`).
  - Every trade (by hand, approvals, Osprey mixes, Your own mix, rules, recurring buys, catch-up, Auto-trade) goes
    through the same router and risk checks, then Osprey's caps, and is queued as a swap: an order at CoW Protocol that
    can only pay the same wallet, signed by Osprey's key through Privy within Osprey's Privy policy, and booked only
    from its receipt. An order lasts 90 seconds; a hand trade nobody fills near Coinbase's price ends and says so, an
    automatic one orders again at the price then, 3 in all.
  - Caps: `REAL_MONEY_CRYPTO_MAX_TRADE_USD` 100 (a hand buy over it is refused, an automatic one cut, a sell split into
    legs of at most 100 so a stop-loss sells everything), `_MAX_TOTAL_USD` 500 (coins at today's price, plus buys on
    their way, plus this buy), `_MAX_DAY_USD` 1,000, `_MAX_GAP_PCT` 1.5 (the most worse than Coinbase's price an order
    may fill at, fees included). Sells are never blocked by the buy caps. Nobody needs ETH: fees come out of USDC.
  - When crypto is first turned on, a 10% daily and 20% weekly loss limit is set on the real book if none is (they
    pause automation and sell nothing; the owner can change them).
  - Every 5 minutes (every 30 seconds while the app is open) the wallet is reconciled with the books; money that came in or left outside Osprey is booked as a
    transfer, and a shortfall pauses everything.
  - The app: Account, Osprey, **Crypto** is one page with the switch, Deposit (USDC to the address, or Add money by bank or card
    in Privy's window), what the wallet holds, Withdraw (USDC to an address on Base, signed by the person's own Privy
    login, fee out of the USDC), its history and Export key. A payment by bank or card shows as not sure, sent, confirmed
    or arrived until its money is on Base, and paying again before that asks first. Home's Get started: turn on crypto, add money, set a loss limit, choose
    what runs on it. Every trade shows its fees, "Powered by CoW Protocol" and its terms first.
  - `GET /me` `realMoney`: `allowed` (may use real crypto), `cryptoStarted` (has turned it on at least once: the app
    opens on Crypto), `started` (has any real-money account). `GET /real-money` on the real book: `crypto.on`, the caps
    and what is used of them, `wallet` (its `id` at Privy, address, balances), and each swap with its `step` (`approve`
    or `swap`).
  - `REAL_MONEY_CRYPTO_DRY_RUN=1` (how the install starts it): everything up to the order; nothing is signed.
