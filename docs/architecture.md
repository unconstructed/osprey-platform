# How Osprey fits together

The system in layers: what people use, where it runs, our services, the data, the outside services we call, and
the blockchain.

- **Last checked:** 2026-12-04, against this repo's code and the lab's plan (`unconstructed/osprey`,
  `docs/app/technical.md` and `repos.md`, commit `a407f7b`). The plan has the full design; if they disagree, the
  plan wins and this page gets fixed.
- **Agents keep it current** (CLAUDE.md, rule 6). See [Keeping this page current](#keeping-this-page-current).
- **Follows `main` only.** The testnet alpha (the services, and the app on the API) is being built in another
  session on branch `claude/hopeful-feynman-d4i8bv`, pull request 11, not merged yet. When it merges, this page and
  the drawing are updated to show it as built.

## The layers

![Osprey's layers, from the app down to the blockchain](architecture/osprey-architecture.svg)

**Visio file:** [osprey-architecture.vsdx](architecture/osprey-architecture.vsdx). Download it and open it in Visio or
Visio for the web. It has two pages: **Layers** (the picture above) and **Detailed** (below). The Visio file and
both pictures are made by [`build_diagram.py`](architecture/build_diagram.py). To change them, edit that script and
run `python3 docs/architecture/build_diagram.py`. Changes made in Visio itself are lost the next time the script runs.

| Layer | What's in it | Today |
|---|---|---|
| **1. Application** | The Osprey app: one Expo codebase for iOS, Android and web, and what it keeps on the device (the Demo portfolio). An admin dashboard later | Built: Demo trading, live prices, web login |
| **2. Hosting** | App stores, web hosting, our servers, and the front door to them (domain, HTTPS, firewall) | Testing only: Expo Go on your phone, served from the AWS dev box (the build server) |
| **3. Our services** | App API, Permissions, Ramps, Notifications, Nautilus engine, Rules, Trade router, Risk engine, Chain watcher | None built yet |
| **4. Data** | Postgres, Redis, trade queue, secret store, locked archive | Demo data is saved on the device. The AWS dev pieces are set up, but nothing uses them |
| **5. Outside services** | Privy, Coinbase prices, the RPC provider, 0x, Coinbase Onramp and MoonPay, Expo push | Privy (web login), Coinbase prices, the free public RPC |
| **6. Blockchain** | Base | Sepolia testnet only |

## The detailed drawing

[![Every part of Osprey, grouped in boxes, with labelled arrows](architecture/osprey-architecture-detailed.svg)](architecture/osprey-architecture-detailed.svg)

Page 2 of the Visio file, on one large sheet: zoom in on the part you want. Every part sits in a box with the others
it belongs with (the app's screens, the trade router's six steps, the Postgres tables, and so on). Each box is a Visio
group, so it moves as one piece. Arrows are coloured by kind: requests, the trade path, reads and writes, cash in and
out, and strategies from the lab. Solid means it happens today; dashed means planned. Click the picture to open it
full size.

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
  participant S as Device storage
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
  API->>P: get Privy's public keys
  API->>API: check the token against them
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
  A->>API: turn it off
  API->>P: remove our signer, effective at once (the admin can also revoke in bulk)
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
| **Device storage** (built: the phone, or the browser on the web) | Demo cash, holdings and trades (`osprey.demo.v1`); Getting started progress (`osprey.setup.v1`); web only, the open tab and Live/Demo across the slow-login reload, read once (`osprey.place.v1`, session storage) | App | App |
| **Privy** (partly built) | The login, the wallet and its keys, the auto-trading signer and policy | App (login, adding our signer, approvals, sends and cash-outs), Permissions (the policy), Trade router (asks it to sign swaps) | App, API (Privy's public keys, to check logins) |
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
