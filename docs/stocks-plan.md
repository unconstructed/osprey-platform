# Stocks plan

**Since 2026-12-23 the app is for real money** (owner: "i want all this pretend shit in my app off"): stocks trade in each
person's own real-money Alpaca account (decisions 24 and 25). **Since 2026-12-24 there is a separate paper
account** (owner chose "Live first, paper as an option"), where new people start until they connect a real one. It trades stocks in the person's **own** Alpaca
paper account, with its own stock level (copied once), mixes, rules and recurring buys. Where this plan says Demo, read
that paper account; Osprey's shared paper account takes no orders any more, unless `PRETEND_MONEY=1` (tests only).

How Osprey adds stock trading without becoming a broker. **Mostly a plan.** Built so far: stocks in Demo on an
Alpaca paper account, Osprey's or the customer's own (section 11, steps 1 and 2), the risk quiz with the five
levels for stocks and the three access tiers (step 3), the stock mixes in Demo: the five Osprey stock mixes and
Your own stock mix with Test it first (step 4; section 6), and the five rules for stocks, checked once a day, with
Test it first (step 5; section 7). Each build step still needs the owner's OK, and test money only (CLAUDE.md, rule 3) holds throughout: Alpaca paper accounts, no
real money, with two exceptions: the owner's own real-money stock account (decision 24), and invited customers' own
real-money Alpaca accounts (decision 25).

- **Agreed with the owner:** 2026-12-12, in one planning conversation. Every decision below is the owner's unless it
  is marked *proposal*.
- **Numbers marked placeholder** are guesses until the lab has tested them.
- **To check before building:** facts about outside services (Alpaca's paper-account sign-in and free price limits,
  SnapTrade's broker list, trading support and pricing, whether Nautilus has an Alpaca connector) were current to our
  knowledge in mid-2026 and change often. The Nautilus question is answered in section 3.

## 1. Decisions

| # | Decision |
|---|---|
| 1 | Osprey is not a broker. Customers trade at a real broker; Osprey sends the orders. |
| 2 | **Alpaca first**, embedded in the app. **SnapTrade later** for every other broker. **No direct adapters** for single brokers. |
| 3 | The goal is **index-like returns without the big drops**. Beating the index outright is only a stretch goal. Protecting gains from large drops is a priority. |
| 4 | Same approach as crypto: **quant trading with training wheels** (Approve each trade, limits, fee guards, kill switch, a plain-English why). |
| 5 | Customers can build **their own stock mixes** (a "user-made ETF") and **their own stock rules**. |
| 6 | **Stock rules run in Nautilus**, so a rule's history test uses the same code as the live rule. Crypto rules stay in the API for now. |
| 7 | **A risk quiz** gives each customer a risk level (this brings back the customer risk level removed on 2026-12-05, as a quiz that sets guardrails, not a slider). Osprey suggests the safest setup; a customer who wants full access gets **God mode**. |
| 8 | God mode leaves out **margin, options and shorting** at first. |
| 9 | **Osprey stock mixes**: one ready-made mix for each of the five risk levels. |
| 10 | **Every strategy goes through the lab** (`unconstructed/osprey`) before customers can use it. The app only receives finished, approved, versioned strategies. |
| 11 | **Ongoing research** runs in the lab: a promotion ladder every idea climbs. **No Lab screen in the app** (2026-12-15, owner: "that's a no no"). |
| 12 | When Osprey improves a mix, the customer **approves each new version**; automatic updates are opt-in. |
| 13 | A **staging copy** of the stack runs on the same dev box. |
| 14 | No crypto slice inside Osprey stock mixes at first (crypto sits in the wallet, stocks at the broker). |
| 15 | **Hard gate:** a securities lawyer reviews the plan (above all the quiz, God mode, auto-trading and any shown backtest results) before any real money. **Cleared 2026-12-14** (owner: the lawyer OK'd it). Test money only (CLAUDE.md rule 3) still holds. |
| 16 | **Stocks sit beside crypto, not in a new tab** (2026-12-13): a Crypto / Stocks switch on Home, Strategies and Trade (section 2). |
| 17 | **Demo stocks come first** (2026-12-13), with **two Demo balances shown as one total** (2026-12-14, replacing "one shared pretend cash"): crypto Demo cash stays on the API; stock cash is the Alpaca paper account's. Home shows one total, split on tap. Nothing converts between them. |
| 18 | The risk quiz applies to **stocks only** at first; crypto stays as it is (2026-12-13). |
| 19 | **One lab** for crypto and stocks (2026-12-12); the lab's stock rules are in its `docs/stocks/phase-0.md`. |
| 20 | **Demo stocks run on an Alpaca paper account** (2026-12-14): Alpaca's pretend money, real prices, market hours and fills. No Osprey pretend stock bank: orders go to Alpaca, and cash, holdings and fills come back from it (the broker's records win). First Osprey's own paper account for every Demo user; then each customer can connect their own (Alpaca's sign-in, paper only). |
| 21 | **Free prices:** Alpaca's market data, IEX feed, with Osprey's own key for every price (one feed), also for customers who connect their own account (2026-12-14). Past daily bars ask the SIP feed, still free when over 15 minutes old, because IEX's start in mid-2020 (2026-12-15, owner: "5 years isn't really enough"). |
| 22 | **SnapTrade is a paid feature**, behind the customer subscription (2026-12-15, owner). It waits until the subscription is set up (its price and checkout are open questions in the lab repo, `docs/app/business.md`). | **Changed 2026-12-26 (owner): built now,** "customers who have a broker will connect through snaptrade"; new accounts open at Alpaca. Owner only until `SNAPTRADE_FOR=all`; stocks trade there with real money (`snapbroker.py`), at a broker only after a real order with part shares went through; whether customers pay for it is still open. Crypto trades in a connected Coinbase too, in a book of its own (`coinbase/`), the owner only.
| 23 | **Test it first covers about 10 years** (from late 2016, Alpaca's free daily bars) for now (2026-12-15, owner). Older years would need a paid data plan and stand-ins for funds younger than the test; the lab's own studies cover 2000 and 2008. |
| 24 | **Real money for stocks, the owner only, capped** (2026-12-16, owner: "i should be the only one with real money trading and access right now"; cleared under decision 15). The owner, and nobody else, trades stocks with real money in the owner's own live Alpaca account: an Account switch that needs REAL MONEY typed, kept on the server, at most `REAL_MONEY_MAX_TRADE_USD` a buy and `REAL_MONEY_MAX_TOTAL_USD` in stocks (100 and 500 USD by default, set on the server; sells are never capped). The key and the owner's Privy DID live only in the dev box's `.env`. Every other customer, and the owner's Demo, stays on paper; crypto stays testnet. The app is not published. Still to mention to the lawyer: God mode's 24-hour wait was dropped (2026-12-15). Built: `docs/architecture.md` (Real money for stocks), `deploy/devbox/README.md` (Real money, owner only). |
| 25 | **Real money for stocks, invited customers, their own accounts, capped** (2026-12-20, owner: "I can change my own rule. Customers will need to trade real money soon anyway.", "there is no legal blocker we are not giving advice users are setting up their own trades", "building the ability for users to connect their own broker"; cleared under decision 15). A customer on the invite list (`REAL_MONEY_INVITED_DIDS` in the dev box's `.env`: their Privy DIDs, or `all` for every customer who logs in, the owner's choice the same day after "I have to add every individual customer?!") connects their own real-money (live) Alpaca account with Alpaca's sign-in on Stock broker, then turns real money on in Account (REAL MONEY typed, then Face ID or a fingerprint where the phone has one). Their orders, mixes, rules and recurring buys then go to their own live account, within the same server caps as the owner's (`REAL_MONEY_MAX_TRADE_USD` and `REAL_MONEY_MAX_TOTAL_USD`), or their own lower ones; sells are never capped. Osprey holds no customer money: Alpaca is the broker. Connecting another account, disconnecting, or leaving the invite list turns it off (nothing is sold). Not yet for everyone: Alpaca must approve Osprey's sign-in app for live accounts (the owner's task), and real customers wait for the fixed domain and the prod account (`infra/PROD.md`). Crypto stays the owner's only. Built: `docs/architecture.md` (Real money for stocks, invited customers), `deploy/devbox/README.md` (Real money for invited customers). |

## 2. Where stocks go in the app

Agreed 2026-12-13. Clickable mockup: the "Osprey stocks mockup" design canvas (owner's claude.ai artifacts). The app
keeps its five tabs; stocks are added inside them, not as a sixth tab.

| Tab | What changes |
|---|---|
| **Home** | One total across crypto, stocks and cash. Built for Demo: crypto Demo plus the stock paper account, split on tap; a Crypto / Stocks switch on Holdings. A Crypto / Stocks / Cash switch shows that part's holdings. Stocks show market open or closed. Stock approvals ("Steady mix wants to rebalance") sit with the crypto ones (built, step 4). |
| **Strategies** | A Crypto / Stocks switch. Stocks lists: the quiz banner (until taken), the suggested Osprey mix for the customer's level with Test it first, the five Osprey mixes, Your own stock mix, Your stock rules, and In the lab. Built (steps 3 and 4): the switch, the quiz banner, your stock level, the suggested Osprey mix after the quiz, the five Osprey mixes, your running mixes and Your own stock mix (Test it first is for your own mixes only, until the lab has figures for Osprey's). Your stock rules and In the lab come later (steps 5 to 7). |
| **Trade** | A Crypto / Stocks switch. Stocks: market status, cash, search, funds first; single stocks show "unlocks at" a level when the customer's level is too low. Built (steps 1 and 3). |
| **A stock's page** | Price card and chart, holdings, Buy / Sell in dollars (fractions allowed), Review then Confirm. When the market is closed, an order waits for the open. |
| **Activity** | Stock trades listed with crypto ones, marked by market. |
| **Account** | Osprey, then Stocks (connect Alpaca, status, reconnect, real money), Add an account (through SnapTrade), risk level (retake the quiz), the three access tiers and God mode (typed "I understand", then on at once; owner, 2026-12-15: no 24-hour wait), limits, and the tax export with stock trades. Built (steps 1 to 3): the Stocks page, the stock risk level, the three tiers and God mode; the tax export has no stock trades yet. |

**First time in Stocks:** a short quiz (about 6 questions) → "We suggest Steady" → the suggested mix with Test it
first (its history against the S&P 500, and its worst drop) → where to run it: Demo, or a connected Alpaca paper
account → start, with Approve each trade on.

**Demo, then Live:** Demo stocks use an Alpaca paper account (decision 20): Osprey's own at first, so anyone can try
stocks without connecting anything, or the customer's own once connected. Live stocks use the connected Alpaca paper account; Live shows each market's money
where it really is (the wallet for crypto, the broker for stocks).

**Numbers in the app:** any history figure for an Osprey mix comes from the lab. Until the lab has it, the app shows
none, never a made-up one.

## 3. Brokers

### The broker plug

The trade router talks to one **broker plug**; each broker is one adapter behind it. The plug's actions:

- **connect:** the customer signs in on the broker's own page; we get a token.
- **account:** cash and buying power.
- **positions:** what the account holds.
- **place / cancel order:** each with our own order id, so a retry never trades twice.
- **order updates:** filled, partly filled, rejected (pushed to us or fetched).
- **capabilities:** fractional shares, dollar-amount orders, extended hours, order types.

Strategies, rules and Approve each trade never know which broker is behind the plug.

### The two adapters

| Adapter | Covers | Notes |
|---|---|---|
| **Alpaca** (first) | Customers with an Alpaca account, paper or real | Free paper accounts; sign-in for outside apps; fractional shares. Later, Alpaca's partner setup (the broker inside our app, with sign-up and bank transfers in Osprey) uses largely the same order code. |
| **SnapTrade** (later) | About 20 brokers through one API | Charged per connected customer, so a **paid feature behind the subscription** (decision 22). Trading support differs by broker; the plug's capabilities tell the app what each one can do. |

### Managing connections

- **Tokens** are kept encrypted on the server, never in the app. A job refreshes them; if one expires, the customer is
  asked to sign in again and Osprey pauses that account until they do.
- **The broker's records win.** A job compares our records with the broker's every few minutes and flags any
  difference (it also catches the customer trading by hand).
- **A separate account for Osprey.** We ask customers to open an account just for Osprey, so their own trades never
  mix with Osprey's.
- **One price feed for everyone** (Alpaca's market data), whichever broker a customer uses, so every strategy sees
  the same prices.
- **A kill switch per broker**, and each broker's rate limits respected.

### How a stock trade flows

```
Nautilus decides (mix, rule or strategy)
  → App API: risk checks, Approve each trade, fee guards, kill switch, ledger
  → broker plug → Alpaca or SnapTrade → the customer's broker
  → order updates back to the API → Activity in the app
```

Nautilus never talks to a broker. Every trade passes the API's one safety gate, as crypto trades do today.

### What stocks add to the platform

- **Coins become assets**, each with a kind (coin or stock) and market hours. Today everything assumes 24/7 trading.
- **Stock prices and bars** from Alpaca's market data, in the API's price loop and in the engines. *Checked in
  step 4:* the Nautilus version here (2.0.0rc9) has no Alpaca connector, so engine-stocks reads daily bars through
  the API (`GET /api/internal/stocks/daily`), which holds Osprey's key; the API fetches each symbol once a New York day.
- **Real orders, not instant fills:** an order can fill in part or be rejected, and must be matched back.
- **Market hours:** rules and strategies wait or queue while the market is closed and cope with the gap at the open.
  Day-trading limits and settlement rules apply.
- **Cash accounts only:** no margin, no shorting, no options (decision 8).
- **Stock search** (thousands of symbols against 13 coins), stock pages and holdings in the app.

## 4. Customer risk level

### The quiz

A short quiz (time horizon, how the customer would react to a large drop, experience, how much of their savings this
is) suggests one of five levels. The customer can choose a different level; Osprey only suggests. The quiz can be
retaken once a year or at any time; a change of level moves money gradually over a few weeks, never in one jump.
(Kept in its own table, `stock_profiles`: `users.risk_level`'s default can't say "not taken".)

The five levels reuse the crypto strategies' names, so customers see one scale: **Cash-first, Steady, Balanced, Bold,
Explorer**.

### Guardrails by level

| Access | Who gets it | What is allowed |
|---|---|---|
| **Training wheels** | Default; the quiz's safest result (Cash-first, Steady) | Index funds and ETFs, Auto-trade or Approve each trade (owner, 2026-12-15), a cap on each holding, a pause if the account falls a set %, at most one trade a day per holding |
| **Standard** | The quiz shows experience (Balanced and up) | Single stocks, every rule type |
| **God mode** | Anyone who asks, whatever the quiz says | Any stock or ETF the broker offers, leveraged and inverse ETFs, intraday rules, no caps |

**Unlocking God mode:** a plain-English warning, the customer types "I understand" and confirms with Face ID, and it is on at once (the 24-hour wait was dropped on the owner's word, 2026-12-15; mention it to the lawyer before real money). Always on,
even in God mode: the kill switch, fee-guard warnings and the broker's own limits. Never at first: margin, options,
shorting.

### Built in step 3 (placeholders marked)

- **Endpoints** (under `/api`; they describe the customer, so they work without the Alpaca key):
  `GET /stocks/levels` (the quiz, the five levels for stocks and the three tiers; no login needed),
  `GET /stocks/profile` (your level, the quiz's suggestion and why, your access, God mode),
  `POST /stocks/quiz` (`{ answers }`: scores them and sets your level to the suggestion, a retake too),
  `PUT /stocks/profile/level` (`{ level }`: any of the five, once the quiz is taken),
  `POST /stocks/profile/god-mode` (`{ typed }`: "I understand", then on at once) and
  `DELETE /stocks/profile/god-mode` (cancels it while it waits, or turns it off at once). Code:
  `services/api/src/osprey_api/stocklevels.py` and `routes/stock_levels.py`.
- **Access from the level:** no quiz yet, Cash-first and Steady are Training wheels; Balanced, Bold and Explorer are
  Standard. God mode needs no quiz and overrides both once it is on (worked out on each read, no job). Search and
  quotes say whether each symbol is a fund, a single stock or a leveraged fund.
- **Enforced today, on hand stock orders** (`stocks.place`, after the kill switch):
  - Training wheels buys only the index funds on Osprey's list (any other fund counts as a single stock), and a buy
    may not take one holding past 50% of the stock account's value; buys still waiting for the broker count. It
    allows one trade a day in each holding: buys and sells, counted over the New York day (orders Alpaca refused or
    never got don't count). An order still waiting for the market to open counts until it fills, whatever its day,
    so orders queued on different nights can't stack up for one open; one whose answer was lost counts until the
    broker confirms it, and the customer is told it is still being checked. Before counting, the API brings the
    customer's orders up to date with the broker.
  - Standard adds single stocks and every other fund, with no cap on a holding and no daily count.
  - Leveraged and inverse funds need God mode. God mode removes only Osprey's caps.
  - Sells are never locked, so nobody is trapped in a holding when their access drops.
  - Kept in every tier, God mode too: the kill switch, the customer's own limits, cash only and no shorting.
  - An order these checks refuse never reaches Alpaca and is not in Activity.
- **Activity:** the quiz and level changes show as Level; God mode asked for, cancelled and turned off show as God
  mode. Crypto is unchanged (decision 18), and Reset Demo leaves the stock level alone.
- **Built in step 4:** a stock mix on Training wheels traded with Approve each trade only. **Since 2026-12-15 (owner):**
  every tier may Auto-trade, with the auto-trading permission, and each running mix or rule has an Auto / Approve
  switch on its card in Strategies. Each mix has its own loss limit, which pauses it (section 6). **Not
  yet:** Training wheels' pause on an account-wide fall for hand orders, and moving money gradually after a level
  change.
- **Placeholders** for the owner's OK, marked in the data (`placeholder`, `placeholderFields`), never in the app:
  - the six questions and their points;
  - the score bands (0–3 Cash-first, 4–6 Steady, 7–8 Balanced, 9–10 Bold, 11–12 Explorer);
  - the safety caps (need the money within a year: at most Cash-first; would sell after a 20% fall, first time, or
    more than half your savings: at most Steady);
  - the why and for-who lines;
  - the 50% cap and one trade a day;
  - the hand-made lists of 35 index funds and 38 leveraged or inverse funds, plus names that say so: a word such as
    "Inverse", "Leveraged" or "Bear", a multiple from 1X to 5X ("1.5X", "-1X"), or a name starting "ProShares
    Ultra" or "ProShares Short". Any fund not on the fund list counts as a single stock.
- **In Demo** Osprey's one shared paper account holds every Demo customer's shares, so the 50% cap counts only your
  own hand orders' shares (and your buys still waiting), against the shared account's value. On a customer's own
  connected account it counts that account's holding, less the shares in your stock mixes. Since step 4 a hand
  order uses only the free cash and free shares (what the stock mixes keep is left out), and the 50% cap and one
  trade a day count hand orders only.

## 5. Osprey stock mixes

One ready-made mix per risk level, built in three layers:

1. **Core:** cheap index funds (US stocks, international stocks, bonds) and T-bills (government cash). Most of the
   money.
2. **Gain protection:** the part that keeps the big drops away (decision 3). Two switches for the lab to test:
   - **Trend switch:** when the S&P 500 closes below its 200-day average, part of the stocks moves to T-bills; it moves
     back when the trend recovers. Checked at each day's close, acted on the next morning.
   - **Drop guard:** when the mix falls a set % from its own highest value (locking in part of the gains made), part
     of it moves to T-bills until the trend recovers. Like a trailing stop for the whole mix.
   Both can sell into a dip that quickly recovers (whipsaw), so the lab must show they cost less in good years than
   they save in bad ones.
   **Result (lab, 2026-12): neither passed.** The trend switch cut 2008 a lot but not 2000-02 enough, cost about 2
   points a year, and sold again within 30 days after half its buy-backs (taxes would hurt). The best drop guard
   (60% stocks) failed its one-time final exam on 2015-2019: 5.1% a year against 7.5% for a plain 60/40, and a lower
   Sharpe. So Osprey's mixes are **plain mixes** (owner, 2026-12-15): fixed shares, rebalanced; the protection is
   choosing a calmer level, and each card shows that mix's real worst past drops. Both switches stay options in Your
   own stock mix, which says they did not pass.
3. **Satellite:** the lab's approved strategies (for example momentum or quality). Small, and larger at higher
   levels.

**The lab's plain mixes** (owner, 2026-12-16; lab `research/stock-mixes`, `exports/stock-mixes/mixes_intl.yaml`).
For each level, the highest yearly return whose bad stretch (its worst fall in 1 of 20 simulated histories) fits the
level's loss budget (10 / 20 / 30 / 40 / 50%, still placeholders). Stand-in funds, 1990-07 to 2026-10, costs on:

| Level | Stocks / bonds / T-bills | Bad stretch | 2008-09 | 2022 | Return a year | Satellite |
|---|---|---|---|---|---|---|
| Cash-first | 10 / 30 / 60 | 8.9% | 4.5% | 8.2% | 4.3% | 0% |
| Steady | 30 / 40 / 30 | 19.5% | 14.3% | 15.3% | 6.2% | 0% |
| Balanced | 40 / 60 / 0 | 26.9% | 18.4% | 21.3% | 7.4% | 0% (10% planned) |
| Bold | 60 / 40 / 0 | 37.9% | 31.6% | 22.5% | 8.3% | 0% (20% planned) |
| Explorer | 70 / 30 / 0 | 44.8% | 38.4% | 23.5% | 8.8% | 0% (30% planned) |
| S&P 500 stand-in | 100 / 0 / 0 | 63.3% | 54.6% | 25.5% | 11.0% | |
| God mode | the customer's own | | | | | the customer's own |

Stocks are 70% US, 30% international. No gain protection (above). 2022 is the hard case: bonds fell with stocks.
Limits, in the lab's words: bonds are a 10-year Treasury series (BND is shorter; it fell about 13% in 2022, not 16%);
international is developed markets only (VXUS also holds emerging ones); fund fees aren't charged; the whole history
was used, so these describe the past rather than test it. Open for the lab: real fund prices from 2007, emerging
markets, shorter bonds, the owner's final budgets, taxes.

**Each mix card shows:** the drop it fell most in, next to the S&P 500's over the same drop (for example "2008-09:
−14.3% vs. −54.6% for the S&P 500"), with one line that these are past results from stand-in funds and promise
nothing. The mix page lists every drop, the worst fall, the bad stretch, the return a year against the S&P 500's and
how often it traded; and its benchmark, costs and how it works.

**Use as is, or Make it mine:** "Make it mine" copies an Osprey mix into a Your own stock mix. Osprey's mix never
changes because of a customer's edits, and a customer's copy never changes because of Osprey's.

**New versions:** when the lab improves a mix ("Steady v2"), customers see what changed and why, and approve the move;
automatic updates are opt-in (decision 12).

**Rebalancing** (the lab's rule): checked once a month; when a fund is more than 5 points off its share, every fund
trades back to its share, about 30 minutes after the market opens, when spreads have narrowed. In the past, under
once a year. (Plain monthly rebalancing gave the same falls, about 0.1-0.2 points a year less, and 12 trades a year.)

## 6. Your own stock mix (a user-made ETF)

- Pick stocks and funds and their weights (up to about 30 holdings, placeholder).
- Give it a name of your own, when you build it or later (`name` on `POST` and `PATCH /stocks/subscriptions`).
- Runs in Nautilus, as Your own mix does for crypto today.
- Same rebalancing choices as Osprey mixes, and the gain protection switches as options (the lab tested them and
  they did not pass; the app says so).
- **Test it first:** before it goes live, the customer sees how it would have done over the last 10 years against the
  S&P 500, with its worst drop.
- Fractional shares where the broker has them; otherwise whole shares, and the app says so.
- Each sale at a gain can be taxed; the app shows it.

### Built in step 4 (placeholders marked)

- **Where a mix runs:** on the paper account your hand orders use: Osprey's shared Demo account, or your own once
  connected. Each run keeps its own **book** (its cash and shares, worked out from its own orders' fills), so many
  runs and customers can share one account; a hand order uses only the free cash and free shares (a sell goes by
  shares, so a lower fill never takes a mix's). A run starts with
  at least $100 of free stock cash; one run per Osprey mix, any number of your own.
- **The five Osprey mixes**, version 3 (2026-12-16): the lab's plain mixes (section 5), in SPY (US stocks), VXUS
  (international stocks), BND (bonds) and BIL (T-bills), each with its past figures (`history` in the data, from
  the lab's files). No satellite (the lab has approved none). `placeholder: false`; the loss limits are the lab's
  budgets, still placeholders.

  | Mix | SPY / VXUS / BND / BIL | Loss limit | Version 2 (placeholders, no protection) | Version 1 protection |
  |---|---|---|---|---|
  | Cash-first | 7 / 3 / 30 / 60 | 10% | 21 / 9 / 50 / 20 | all of the stocks part |
  | Steady | 21 / 9 / 40 / 30 | 20% | 35 / 15 / 40 / 10 | 75% |
  | Balanced | 28 / 12 / 60 / 0 | 30% | 49 / 21 / 25 / 5 | half |
  | Bold | 42 / 18 / 40 / 0 | 40% | 60 / 25 / 10 / 5 | a quarter |
  | Explorer | 49 / 21 / 30 / 0 | 50% | 66 / 29 / 0 / 5 | none |

- **Gain protection** (an option in Your own stock mix, and in Osprey mixes started on version 1): the trend switch
  on SPY's close against its 200-day average, with no buffer. The drop guard is an option in your own (5 to 50%, 15%
  suggested); it holds for at least 20 sessions and lets go once SPY has closed above its average for 20 sessions in
  a row. The lab tested both and neither passed (section 5); the builder says so.
- **Rebalancing:** Osprey's mixes (setting `bandPoints: 5`): at the first decision of each month, trade back only when
  a holding is more than 5 points off its share; nothing between checks. The lab checks at the month's last close;
  here the check reads the first close of the new month, a session later. Your own mixes, and Osprey mixes started on
  version 1 or 2 (`bandPoints: 0`): the first session of each month, and when a holding drifts past 25% of its share
  (your own: 5 to 50%). Make it mine copies the shares; the copy rebalances as your own mixes do. engine-stocks decides once a session on the last session's close (after a holiday, the
  session before it, as in Test it first); a decision whose trades can't be planned is made again later. Trades go
  in from 10:00 New York time until 15 minutes before the close, sells first, then buys sized to the cash there
  really is. Approve each trade asks on Home and expires at the window's end; Auto-trade places at once.
- **Your own stock mix:** up to 30 funds and stocks your access allows (Training wheels: the funds on Osprey's list),
  in whole percents, the rest in cash. Make it mine copies an Osprey mix. **Test it first** comes before the start:
  the last 10 years (less when a holding is younger; under a year is refused), 10,000 USD at the start, 0.05% a
  trade (0.01% for SPY, QQQ and DIA), trades at the next session's open, weekly points against the S&P 500, said to
  be hypothetical. A test that fails still lets the mix start. To change a running mix's holdings, stop it and start
  a new one.
- **Controls:** each run's loss limit (Osprey's above; your own 20% unless you pick 5 to 95%) pauses it when it falls
  that far from its high; nothing is sold. Pause, Resume (its high starts again from that day's value), and Stop
  (nothing is sold; the shares stay yours to sell by hand). Pause everything, the kill switch and halting a mix stop
  its trades; disconnecting your own paper account stops the runs in it, and Osprey stops following its orders not
  final yet.
- **Endpoints** (under `/api`): `GET /stocks/mixes`; `GET` and `POST /stocks/subscriptions`; `PATCH` and
  `DELETE /stocks/subscriptions/{id}`; `GET /stocks/rebalances`; `POST /stocks/rebalances/{id}/approve` and
  `/skip`; `POST /stocks/tests` and `GET /stocks/tests/{id}`. Code: `services/strategies/.../stock_mix.py`,
  `services/api/src/osprey_api/stockmix.py`, `stocktests.py` and `routes/stockmixes.py`, and
  `services/engine/src/osprey_engine/stocks.py` and `stocktest.py`. How it flows: `docs/architecture.md`.

## 7. Your own stock rules

**Step 1:** the five existing rules (Buy the dip, Price drop, Buy at a price, Take profit, Trailing stop) for
stocks, with "every buy needs a stop-loss" kept.

**Step 2, the rule builder:** "When [stock] [price / 50-day average / 200-day average / RSI / % below its high] [is
above / is below / crosses] [value], then [buy X USD / sell Y% / move to cash]".

Every rule gets **Test it first** against the S&P 500. Stock rules run in Nautilus (decision 6), so the test and the
live rule are the same code.

### Built in step 5 (placeholders marked)

- **Owner's choices (2026-12-15):** rules are **checked once a day**, after the close, and decided at the 10:00 New
  York window like the mixes (not every minute, as in crypto). The three recommended defaults were accepted: (1) on
  Training wheels every rule trade, stop-loss sales included, waits for Approve each trade; Auto-trade only on
  Standard and God mode, with the auto-trading permission (changed 2026-12-15: every tier may Auto-trade); (2) rule trades are left out of Training wheels' 50% cap
  and one trade a day, like mix trades; (3) the mixes' window, 10:00 New York to 15 minutes before the close, is kept.
- **The five rules on daily closes** (every number a placeholder, `placeholder: true` in the data, never said in the
  app; Alpaca's daily closes adjusted for splits and dividends, up to 240 sessions back):
  - **Buy the dip:** buys 25% of the cash it had when the dip began after a close 5% below the highest close of the
    last 20 trading days, and again after each further 5% fall, using at most 100% of that cash.
  - **Price drop:** buys 100 USD after a close 5% below the highest close of the last 5 trading days, at most 4
    times in 30 days.
  - **Buy at a price:** one stock or fund; buys 100 USD once, after a close at or below your price.
  - **Take profit:** sells 25% of your shares after a close 20% above what you paid (or above its last sale).
  - **Trailing stop:** sells all your shares after a close 10% below their highest close since you held them.
  - A rule watches 1 to 10 stocks or funds, each on its own, with one trade per symbol a day; a day's trades go
    together, sells first, then buys. A rule made while the market is open first looks the next trading day, on
    that day's close, never on a close from before it was made.
- **Money per rule against your own shares:** a rule that buys keeps its own money (at least 100 USD of free stock
  cash) as its **book**, like a mix: it buys only with that cash and sells only the shares it bought. Take profit
  and Trailing stop keep no money: they sell only **your own** shares, the free ones that no mix or rule holds (on
  Osprey's shared Demo account, never more than your own orders bought), sized when the order is sent, and the money
  from a sale is your free stock cash. What you paid is first in, first out over your orders; on your own paper
  account only orders since you connected it count, and it is never below Alpaca's average price, so a wrong figure
  can only make Take profit wait. At most 20 live rules per customer.
- **Lots and the stop-loss:** every rule that buys needs a stop-loss (2 to 50%, 10% suggested), with an optional
  take-profit (2 to 100%). Each filled buy is a lot; a lot is sold after a close that far below (or above) its
  price, and a part fill leaves the rest open. Buy the dip sells all its lots of a stock at once, from the average
  price paid (owner, 2026-12-24), and after a stop-loss buys no more of it in that dip. **Splits:** a close 20% or more away from the one the rule last saw
  counts as a split, and moves its lots' prices (and Buy at a price's price) to match.
- **The once-a-day warning**, in the app beside the stop-loss: "Checked once a day, after the close". A stop-loss
  sells the next trading day, so a fast fall, or a lower open after news, can go past it. Your per-trade and per-day
  limits apply to its sales too, and a sale you don't approve is asked again the next trading day.
- **Access:** Training wheels: a rule that buys holds only the funds on Osprey's list (Auto-trade allowed since 2026-12-15)
  (Take profit and Trailing stop can watch any of your shares; their sales count as your trade in that holding that
  day). Standard adds single stocks and other funds; God mode adds leveraged and inverse funds.
- **Test it first** comes before the start, for exactly the settings you start: the same rule on real past prices
  (about 10 years, from late 2016), checked once a day, with the rule's money (or 10,000 USD of the shares a Take
  profit or Trailing stop rule watches, bought at the start), trading costs, against the S&P 500 with the same money.
- **Controls:** Pause and Resume, and Delete (nothing is sold: a rule's cash and shares become free). To change a
  rule's settings, delete it and make a new one; money can be added or taken out while it runs, by hand or with auto
  top-up (owner, 2026-12-24: "for all strategies"). Pause everything, the kill switch and halting a kind of rule
  (`halted:rule:<template>`) stop its looks and its stop-loss sales.
- **In the app:** Strategies, Stocks, **Your stock rules**: each rule's row, Make a stock rule (pick the kind, its
  stocks, settings, stop-loss, money and how it trades, then Test it first and Start this rule), and its page (its
  money, open buys with their stop-loss prices, a trade waiting for you, Pause or Delete). Its trades wait on Home
  like a mix's.
- **Endpoints** (under `/api`): `GET /stocks/rules/templates`; `GET` and `POST /stocks/rules`; `PATCH` and
  `DELETE /stocks/rules/{id}`; `POST /stocks/rules/tests` and `GET /stocks/rules/tests/{id}`; its trades come through
  `GET /stocks/rebalances` (`kind: "rule"`) and the mixes' approve and skip. Code:
  `services/strategies/.../stock_rules.py`, `services/api/src/osprey_api/stockrules.py` (with `stockmix.py`,
  `stocktests.py` and `routes/stockrules.py`), `services/engine/src/osprey_engine/stocks.py` and `stocktest.py`, and
  the app's `apps/mobile/src/screens/strategies/StockRuleNewScreen.tsx`, `StockRuleScreen.tsx` and `stockRules.ts`.
  How it flows: `docs/architecture.md`. Rules are stored as runs (`stock_subscriptions`, mix `"rule:<template>"`):
  no new table.

### Recurring stock buys (built 2026-12-16, owner's ask)

- A stock or fund, an amount ($1 or more), and every trading day, a weekday each week, or the first trading day of
  each month, bought at 9:35 New York time. A holiday's run waits for the next open; a run due while trading is
  paused is skipped. Trade › Stocks › Recurring buys.
- Each run is a hand order (`stocks.place`): your access tier, the kill switch, free stock cash and your limits all
  apply. Auto-trade needs the auto-trading permission and stays within its cap a trade; otherwise the run waits for
  your OK. Approve each trade: a run waits until the market closes, then lapses. The card has the same Auto / Approve
  switch as a running strategy.
- Code: `services/api/src/osprey_api/stockrecurring.py`, `routes/stock_recurring.py`, table `stock_recurring_buys`;
  the app's `apps/mobile/src/screens/trade/StockRecurringScreen.tsx`, `StockRecurringEditScreen.tsx` and
  `stockSchedule.ts`. PLACEHOLDER: at most 20 a customer.

## 8. Strategies and the lab

Every strategy, every Osprey mix and both gain protection switches go through the lab (decision 10). The lab ships
them as a versioned Python package; this repo never copies strategy code in (CLAUDE.md).

### Phase 0: define "win" before testing

- **Benchmarks:** SPY (S&P 500), QQQ (Nasdaq-100), DIA (Dow), with dividends reinvested; for the Osprey mixes, also a
  plain stocks-and-bonds mix of the same level.
- **Measures:** yearly return, Sharpe (return for the risk taken), the largest drop from a high, the time to recover
  from it, and how much of the result is just the market.
- **The bar:** a smaller worst drop than the benchmark at a similar yearly return, through the dot-com crash, 2008,
  2020 and 2022, not only the good years.
- **Write each idea down before testing it.**

### Phase 1: clean data

- **Survivorship-free:** stocks that were later delisted are included; free sources mostly hold only today's
  survivors, which flatters every strategy.
- **Index membership as it was on each date.**
- **Splits, dividends,** and company figures as they were known at the time.
- The FMP and Alpha Vantage connectors are fine for a first look. Serious testing needs a paid survivorship-free
  dataset (roughly a few hundred USD a year): **owner's OK first**.

### Phase 2: ideas, simplest and best-supported first

| # | Idea | Aim | Notes |
|---|---|---|---|
| 1 | Index plus trend switch (S&P above its 200-day average, else T-bills) | Similar return, far smaller drops | The core of gain protection; a few trades a year |
| 2 | Drop guard (sell part when the mix falls a set % from its high) | Lock in gains | Test against whipsaw |
| 3 | Dual momentum (US stocks, international or bonds, whichever rose most over 12 months) | Step aside in bear markets | Monthly |
| 4 | Sector rotation (top 3 of 11 sector ETFs by 6–12 month momentum) | Ride strong sectors | ETFs only, monthly |
| 5 | Stock momentum (strongest S&P 500 stocks over 12 months, monthly) | Beat the index | Decades of evidence; sharp crashes when markets turn |
| 6 | Quality and value (profitable, low debt, cheap) | Beat slowly | Needs point-in-time company figures |
| 7 | Low volatility | Better return for the risk | Lags in strong bull markets |
| 8 | Short-term bounce (buy short dips in the index) | Small, frequent gains | Costs and taxes eat it |
| 9 | Event signals (after-earnings drift, insider buying, congressional trades) | Extra edge | Mixed evidence, delayed disclosure |

**Not in the first round:** leverage, leveraged ETFs, shorting, options, machine learning on prices alone.

### Phase 3: test without fooling ourselves

- **Seal the recent years** (for example 2019–2026) until the very end.
- **Walk-forward:** tune on one stretch of years, test on the next, repeat.
- **Real costs:** the spread and slippage (commissions are mostly zero; the spread is not).
- **Taxes:** short-term gains cost more than buy-and-hold in a taxable account.
- **No lucky settings:** discount for the number of ideas tried (the "deflated Sharpe"), and nearby settings must
  work too.

### Phase 4: paper

Survivors run on Alpaca paper accounts for 3–6 months beside SPY. Real results must match the backtest.

### Phase 5: ship

As the satellite of an Osprey mix, or as a strategy card, with training wheels on and the owner's OK. Any backtest
shown to customers must follow the rules for showing hypothetical results (part of the lawyer's review).

## 9. Ongoing research

### The promotion ladder

```
Idea → Backtest → Sealed years → Paper (shadow) 3–6 months → Owner's OK → Live as a new version → Watched → Retired
```

Most ideas fail; that is the point.

### What runs on a schedule (plain Python in the lab, no AI tokens)

- **Nightly:** each live strategy against what its backtest predicted; flag one behaving outside its tested range.
  It flags only; it never changes anything by itself.
- **Weekly:** re-run every strategy on the newest data and update its numbers.
- **All the time:** candidates trade on paper beside the live versions.

### Where ideas come from

The owner, research papers, the rules customers build (counted anonymously, for example "many people build RSI dip
rules"), and later, within a monthly token budget the owner sets, Claude proposing and coding a test each month. Every
test is logged; the more ideas tried, the higher the bar a winner must clear.

## 10. Shipping without breaking the app

1. **Versioned strategies, never edited in place.** v2 runs beside v1; customers move when they approve.
2. **Shadow mode first:** a new version decides on live data but sends no orders, for a few weeks.
3. **Small rollout first:** the owner's account, then a few customers, then everyone. Feature switches hide new
   screens until they are turned on.
4. **One-tap rollback** to the previous version; the kill switch stays.
5. **A standard test every strategy package must pass before it loads:** valid targets, missing data handled, no
   trades while the market is closed, and a frozen history snapshot giving the same trades unless the version
   changed.
6. **Logic on the server:** new mixes and strategies arrive as cards from the API, without an app store update. Small
   app fixes can ship through Expo's over-the-air updates, in stages (*to check:* its free plan).
7. **Database changes only add:** new columns and tables; nothing renamed or dropped in the same release.
8. **Staging:** a second copy of the stack on the same dev box (no extra AWS cost); new versions run there first.

## 11. Build order

One PR per step, each with lint, typecheck and tests passing, and the owner's OK before it starts. Token figures are
rough.

**App track (this repo):**

| # | Step | Rough tokens |
|---|---|---|
| 1 | **Stocks in Demo on Osprey's Alpaca paper account** (built, PR 1; owner's plan of 2026-12-14): coins become assets; the broker plug with an Alpaca adapter; stock prices, search and market hours from Alpaca; a stock's page with Buy / Sell in dollars; holdings and cash from Alpaca; stock trades in Activity; a stock broker card in Account | 700k–1.2M for steps 1 and 2 |
| 2 | **Each customer connects their own Alpaca paper account** (built, PR 2): Alpaca's sign-in (paper), connect, status, disconnect in Account; the token encrypted on the server | (with step 1) |
| 3 | **Risk quiz, the five levels and the three access tiers** (built, PR 3): the quiz, your stock level and God mode in Strategies and Account; access checked on every hand stock order (section 4) | 200–300k |
| 4 | **Osprey stock mixes (placeholder numbers) and Your own stock mix, in Nautilus, with Test it first** (built, PR 4): the five Osprey mixes and Your own stock mix in Strategies, decided once a session by a seventh engine, engine-stocks; Approve each trade on Home, or Auto-trade; a loss limit per mix; Test it first as a Nautilus backtest (section 6) | 400–700k |
| 5 | **The five rules for stocks, in Nautilus, checked once a day** (built, PR 5): Buy the dip, Price drop, Buy at a price, Take profit and Trailing stop in Strategies, decided once a session on daily closes by engine-stocks; a stop-loss on every buy; Approve each trade on Home, or Auto-trade; Test it first (section 7) | 400–600k |
| 6 | Rule builder | 500–800k |
| 7 | ~~Osprey Lab screen~~: dropped, no Lab screen in the app (decision 11) | - |
| 8 | SnapTrade adapter, behind the paid subscription: waits until the subscription is set up (decision 22) | 300–500k |

About **2.9–4.7M tokens** in all.

**Lab track (`unconstructed/osprey`, alongside):** Phase 0 brief (100–200k), data and a stock backtest setup
(0.5–1M), the Phase 2 ideas, gain protection first (1–1.5M), then the scheduled research jobs. About **2–3M tokens**,
plus the data subscription.

**Where things stand (2026-12-14):** the lab's Phase 0 brief is approved and merged; the lab is widening its
multi-asset runner to any assets (`docs/stocks/runner-plan.md` in the lab). App steps 1 to 5 are built (step 2's sign-in needs the owner's Alpaca OAuth app: `deploy/devbox/README.md`); step 6, the rule builder, is next on the owner's OK.

**A change for Demo users since step 3:** anyone who hasn't taken the quiz has Training wheels, so a buy of a single
stock (AAPL, say) that worked before is refused until they take the quiz and pick Balanced or higher, or turn on
God mode. Stocks they already hold stay, and they can still sell them.

**Follow-ups from step 1:** the **staging copy** (decision 13) is left out: a second copy of the stack, with its seven
engines, does not fit the dev box's 2 GB of memory next to the first, so it needs a bigger box (a cost: owner's OK)
or a staging copy without engines. Not yet in the app: stock trades in the tax export, the chart's stock part on Home (the chart and its change are crypto only), cancelling an order
that waits for the open, and loss limits counting stocks.

**Follow-ups from step 3:** Training wheels' Approve each trade came with step 4 (for the stock mixes); its pause on
an account-wide fall and moving money gradually after a level change are still to do (below).

**Follow-ups from step 4:**
- The **satellite** slice is left out until the lab approves one.
- **Osprey mix figures:** done in version 3 (the lab's figures). Still to do: Test it first on Osprey's mixes, and
  rerunning the figures on real fund prices once the lab has them (its open research).
- **New versions** (decision 12): version 2 (2026-12-15) turned gain protection off; version 3 (2026-12-16) brought
  the lab's shares and rebalance rule. A run keeps the settings it started with (version 1's trend switch included):
  nothing changes them without the customer. Its page says a newer version exists and that stopping and starting
  again moves to it. A one-tap upgrade flow is still to build.
- **A level change** does not touch running mixes; moving money gradually is not built.
- **Running mixes inside Home's holdings** (and the stock part of Home's chart).
- **Training wheels' account-wide fall pause** for hand orders (the mixes have their own loss limit).
- **Test it first's data:** checked on the dev box (2026-12-15). On the free IEX feed a 30-fund test began only in
  June 2021 (its daily bars start in mid-2020); past daily bars now come from the SIP feed (free for bars over 15
  minutes old; IEX if Alpaca refuses it), and the same test begins on 12 December 2016 (decision 23).
  `adjustment=all` and paging work. Still to check: how an unknown symbol is answered, and `docker stats` while a
  30-holding test runs (about 285 MB measured locally, against engine-stocks' 384 MB limit).
- **Smaller gaps in the app:** the run page changes only Pause and Resume (the API also takes the mode and the loss
  limit); the builder's draft is lost when you leave it; Home's "Get started" card counts crypto only.
- **For the lab:** the trend switch has no buffer, so it can flip often around the average (whipsaw). Answered: it
  failed the lab's tests, and Osprey's mixes no longer use it (section 5).

**Follow-ups from step 5:**
- **Splits:** a book's share count still doesn't follow a split (step 4's gap), so after a split a stop-loss sells
  only the book's shares and the rest stay yours; Take profit stops selling a stock once it sees a split while you
  hold it (what you paid is in the old prices). On your own paper account it sells again once you have sold all of
  it and hold it again; on Demo it keeps waiting.
- **Changes in the app:** a rule's page changes only Pause and Resume (the API also takes the mode); to change its
  settings, delete it and make a new one.
- **Approvals the evening before:** a rule decides at 10:00 New York on the last close, so a stop-loss sale waits for
  the morning; asking the evening before, right after the close, is not built.
- **Test it first** has no "held without the rule" line to compare a Take profit or Trailing stop rule with simply
  keeping the shares.
- **The API's daily bars** are kept in memory per symbol for a New York day; many customers watching many symbols
  will need a shared store (price history, planned).
- **$1 legs (done 2026-12-15, owner):** Alpaca's smallest order is 1 USD, so an amount near 1 USD may never trade
  after rounding: Price drop's and Buy at a price's smallest amount is now 2 USD (`MIN_AMOUNT_USD`).

## 12. Things that need the owner's OK (money or risk)

- SnapTrade (charged per connected customer): a paid feature, once the subscription is set up (decision 22).
- A survivorship-free stock dataset.
- A paid data plan for stock prices before 2016, if Test it first should reach further back (decision 23).
- Any extra compute for research jobs beyond the dev box.
- Real money of any kind: only after the lawyer's review (decision 15). The exceptions so far: the owner's own
  real-money stock account, owner only and capped (decision 24, 2026-12-16), and invited customers' own real-money
  Alpaca accounts, capped (decision 25, 2026-12-20).
