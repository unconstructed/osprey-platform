# Osprey platform

The Osprey app and its backend, in one repo: the mobile app now, the admin dashboard and backend services later.
The product plan lives in the lab repo, `unconstructed/osprey`, under `docs/app/` (`README.md`, `features.md`,
`technical.md`, `repos.md`). Read only the parts a task needs.

## Owner's rules (always)

1. **Simplicity wins.** Pick the simplest thing that works. No extra layers, tools or services "for later".
2. **Tokens cost the owner money.** Before launching an agent or any job likely to write more than about 500,000
   tokens or run longer than about 15 minutes, give a rough token estimate and wait for an OK. Do small things
   directly. Read only the files you need.
3. **Test money only for now.** Base Sepolia (testnet) only. No real funds, no mainnet transactions, and nothing
   that costs money (AWS, paid plans, paid APIs) without the owner's OK first. Three exceptions, all capped: the
   owner's own real-money Alpaca stock account (owner, 2026-12-16; `REAL_MONEY_MAX_*`), or the stock account they
   pick at a broker connected through SnapTrade,
   within the same caps (owner, 2026-12-26: "alright we need to build it all! the privy shit and the snaptrade shit";
   customers only once `SNAPTRADE_FOR=all`, and only at brokers tried with a real order), and crypto in the owner's own
   Coinbase connected the same way (the same words; owner only; `REAL_MONEY_CRYPTO_MAX_*`, counted for it alone); invited customers' own
   real-money Alpaca stock accounts, connected with Alpaca's sign-in, for the Privy users on `REAL_MONEY_INVITED_DIDS`
   (`all`: everyone who logs in), within the same caps or their own lower ones (owner, 2026-12-20: "I can change my own rule. Customers will need to
   trade real money soon anyway."; `docs/stocks-plan.md` decision 25); and real-money crypto on Base mainnet from the
   owner's own Privy wallet, owner only, signed by Osprey's key within its caps and a Privy policy, on free plans only
   (owner, 2026-12-16: "I want real money in crypto as wel", "We want to get to production ready so do what gets us
   there no shortcuts"; this sentence: "Yes to all"; `REAL_MONEY_CRYPTO_*`, `docs/real-money-crypto.md`). Everything
   else stays test money.
4. **No secrets in code, chat or logs.** Public config (for example the Privy App ID) goes in app config or
   `.env.example`; real secrets (the Privy App Secret, keys) go in a git-ignored `.env` or a secure store, and the
   mobile app never holds one.
5. **Report back** in plain English, short enough to read on a phone:
   **Tasks run**, **What was done**, **Why**, **Token cost** (used vs. estimate), **Questions for you**
   (numbered, recommendation first), **What's next**.
6. **Keep the map current.** `docs/architecture.md` shows every piece of the system, how they connect and who reads
   and writes what. A change that adds, removes or renames a service, data store or outside service, changes a
   flow or who reads or writes what, or moves a piece from planned to built updates that page in the same commit.
   Its drawing (`docs/architecture/osprey-architecture.vsdx`, for Visio: page 1 Layers, page 2 Detailed, with an
   `.svg` preview of each) is made by `docs/architecture/build_diagram.py`: edit the script and run it, never the
   drawing. On the detailed page every part sits inside a group box. A change to an outside service also updates
   `docs/third-party-services.md`. The `system-architect` agent (`.claude/agents/system-architect.md`) checks both.

## Layout

```
osprey-platform/
├── apps/mobile/        # Expo (React Native, TypeScript): iOS and Android
├── packages/shared/    # types shared by the app and, later, the services
├── docs/architecture.md  # how every piece fits together: layer drawing, flows, reads and writes (rule 6)
├── docs/architecture/  # the Visio drawing (2 pages), an .svg preview of each, and build_diagram.py, which makes them
├── docs/third-party-services.md  # every outside service and tool: what, how, why; and how the backend network talks
├── docs/design/        # the app's look: orrery-home-directions.html (open in a browser)
├── docs/stocks-plan.md # the agreed plan for stock trading (Alpaca, SnapTrade, risk quiz, stock mixes, stock rules); stocks, stock mixes, stock rules and recurring stock buys built
├── docs/alpha-spec.md  # the alpha's contract: screens, API, engine, strategies (the source of truth for what is built)
├── docs/real-money-crypto.md  # the owner-only real-money crypto path and its caps
├── services/           # Python: api (FastAPI), engine (one NautilusTrader process per strategy), strategies
├── deploy/devbox/      # one command installs or updates the whole alpha on the AWS dev box
└── infra/              # Terraform for AWS (dev box now; PROD.md for later)
```

pnpm workspaces. Add a tool only when a task needs it.

## First version (testnet alpha)

Build in this order, one commit per step, each with lint, typecheck and a few unit tests passing:

1. **Skeleton:** the workspace, the Expo app that opens to a home screen, `packages/shared`.
2. **Login and wallet:** Privy login (email) with an embedded wallet on Base Sepolia; show the address and the
   test-ETH and test-USDC balances. Web: done (Privy's React SDK, `src/wallet/WalletProvider.web.tsx`; the public
   App ID is in `apps/mobile/src/config.ts`). Phone: waits for the development build (below).
3. **"Hold this mix" screen:** pick a mix of BTC, ETH and USDC, see the current mix against the target, and a
   preview of the trades a rebalance would make. Placeholder prices and balances; no swap is sent. Since 2026-12-04
   (owner) it is **Your own mix**, a strategy the customer sets up, its risk level taken from the mix
   (`docs/alpha-spec.md` section 7).
4. **Placeholder strategy signals:** a fake feed of signals in the schema of `docs/app/technical.md`, shown in
   the app. No real strategy, no trading.
5. **Pretend trading (Demo):** 10,000 USD of pretend money kept on the device; buy and sell any coin
   Coinbase prices in USD (the API reads the list from Coinbase; the featured coins and the offline fallback are
   `packages/shared/coins.json`) at live prices from Coinbase's free public feed, with a 0.3% placeholder fee;
   the sample signal's Approve fills at the live price; Activity lists every trade. Done (owner, 2026-11-29:
   "both", "we want access to more coin"). Built before step 2. Since the alpha (2026-11-30) Demo runs on
   the API (`services/api`), not on the device; see `docs/alpha-spec.md`.
6. **Paper to start, then real money** (owner, 2026-12-23: "i want all this pretend shit in my app off"; 2026-12-24: chose
   "Live first, paper as an option", then new people on paper first): after login the app opens on the person's **paper
   account** until they have a real-money account (`me.realMoney.started`), then always on real money. With real money the
   owner has two sides, Crypto (the wallet on Base) and Stocks (Alpaca); everyone else has Stocks. Account switches
   between the two. The paper account is separate (`services/api/src/osprey_api/pretend.py`): 10,000 USD of paper cash for crypto, and stocks in their own Alpaca
   paper account. Nothing is shared with real money but the login and a copy of the stock level. The test wallet, Demo,
   the pretend bank and the dev tools screen are gone from the app (`PRETEND_MONEY=1` is for the server's tests only).

## Running the app

The owner has no Mac: the app is built on the AWS dev box (`osprey-dev`, a Linux server on EC2) and tested on the
owner's own phone. No iOS Simulator (it needs a Mac).

- **Steps 1, 3 and 4:** `pnpm install`, then `cd apps/mobile && npx expo start --tunnel`, and scan the QR code with
  the free Expo Go app on the phone (the tunnel lets the phone reach the dev box).
- **Web (login works here):** `cd apps/mobile && npx expo start --web`, then open http://localhost:8081. The
  Privy dashboard must list that address under allowed domains. The first login window takes a few seconds in dev.
- **AWS dev box (the whole alpha):** one command in Session Manager installs or updates it, then open
  http://localhost:8000 through a port forward, or a phone through a Cloudflare tunnel: `deploy/devbox/README.md`.
  The box costs about 19 USD a month while running; stop it when not in use.
- **Login on the phone:** Privy's phone SDK uses native code, so it does not run in Expo Go. It needs a
  development build (EAS Build, Expo's cloud builder; free plan) installed on the phone. Android: an APK, free.
  iPhone (the owner's phone): needs an Apple Developer account (99 USD a year); ask the owner before anything
  that costs money. Until then the phone app says login comes with the phone build; the web app works in the phone's browser.

## Not here

The lab (data, backtests, strategy approval) stays in `unconstructed/osprey`. Strategy decision code comes from the
lab later as a published Python package, never copied in.
