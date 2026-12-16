# Real money for crypto: the owner's runbook

How the owner sets up, runs, stops and recovers real-money crypto. The owner only: everyone else keeps pretend-money
crypto exactly as before.

- **What it is:** swaps of coins on Base against USDC (the cash) on Base mainnet (chain 8453): BTC (held as cbBTC)
  and ETH (held as WETH) by default, and any of the 35 checked Base coins in `packages/shared/real-coins.json` (XRP as
  cbXRP, AERO, SOL...) once it passes [the liquidity check](#choosing-the-coins) and `REAL_MONEY_CRYPTO_COINS` lists
  it, from the owner's own Privy wallet. Each swap is a 0x quote that Osprey decodes and checks in full, signed by
  Osprey's own key (`osprey-signer`) through Privy, within Osprey's caps and a Privy policy that Privy enforces. Hand
  trades, approvals, Osprey mixes, Your own mix, rules, recurring buys, catch-ups and Auto-trade all work this way.
- **The owner's OK** (2026-12-16, in the owner's words): "I want real money in crypto as wel", "We want to get to
  production ready so do what gets us there no shortcuts", "Approve everything once you complete the design while I
  sleep".
- **Status:** built, not set up on the box yet. Nothing has been sent to Base mainnet, Privy's server API or 0x. It
  starts in a dry run.
- **Where:** the dev box, on the web, through the Session Manager port forward only (`http://localhost:8000`), never
  the public Cloudflare tunnel (`infra/PROD.md`). The API enforces it: real money (crypto and stocks) is refused with
  403 `real_money_local_only` for any request that came through Cloudflare (its `Cf-*` headers) or for a host other
  than localhost. The phone has no real money.
- **Setup, step by step:** [deploy/devbox/README.md, Real money for crypto](../deploy/devbox/README.md#real-money-for-crypto-owner-only).
  **How it works:** [architecture.md](architecture.md), the real-money flows. **Outside services:**
  [third-party-services.md](third-party-services.md).

## Decided for the owner overnight (change any)

The owner asked for everything to be approved overnight. These were decided then; each can be changed.

| # | Decided | To change it |
|---|---|---|
| 1 | **Consent:** the owner's words above. CLAUDE.md rule 3 names real-money crypto as its second exception (owner, 2026-12-16: "Yes to all"; [below](#claudemd-rule-3)) | Edit rule 3 |
| 2 | **A separate real book:** its own account starting at $0 (never pretend cash, never reset), shown only in the app's Real money mode, with its own limits, pause, Activity and inbox | Not a setting |
| 3 | **Coins:** USDC as cash; the coins `REAL_MONEY_CRYPTO_COINS` lists from the 35 in `packages/shared/real-coins.json` (each checked on 2026-12-16; BTC as cbBTC, ETH as WETH); unset, BTC and ETH only, never the whole list. Strategies whose coins aren't all traded can't run on real money | Set it from [the liquidity check's last line](#choosing-the-coins), then [a new policy](#a-new-policy); a coin not in the file needs code |
| 4 | **Where:** the dev box through the port forward, never the tunnel | `infra/PROD.md` |
| 5 | **Go live slowly:** a day of dry run, then 5 USD swaps, then at most about 100 USD in the wallet until the owner decides on an independent security review; afterwards keep the wallet near the caps, not more | The owner's call, any time |
| 6 | **Free plans only, no card:** 0x's free plan (no Osprey fee), a free-tier RPC provider, Privy's free plan. If 0x shows a fee on these pairs or Privy charges for signers, the owner decides before go-live | [What it costs](#what-it-costs) |
| 7 | **Caps:** 100 USD a swap (a hand buy over it is refused, an automatic buy cut, a sell split into swaps of at most 100 USD so a stop-loss sells everything); 500 USD in coins (coins at today's price, plus buys on their way, plus this buy); 1,000 USD traded a UTC day, and buys at most 1,000 USD in any 24 hours (Privy's policy counts a rolling 24 hours); slippage at most 0.5%; at most 1% worse than Coinbase's price (a sell may be up to 5% better); 0.0005 ETH kept for network fees. Sells are never blocked by the buy caps, nor by the Auto-trade permission's caps | `.env`, then [a new policy](#a-new-policy) |
| 8 | **Preset protection:** the first time crypto is turned on, a 10% daily and 20% weekly loss limit on the real book. They pause automatic trading and sell nothing. While paused, stop-losses and take-profits don't fire either; a sell already under way still finishes | Real money, Account, Limits |
| 9 | **Backups:** a copy every night on the box; a copy to S3 only when the owner sets a bucket (a few cents a month) | [deploy/devbox/README.md, Backups](../deploy/devbox/README.md#backups) |
| 10 | **One signing path:** Osprey's key signs every real swap: after the owner's tap (Review, then Confirm, or Approve) or under the owner's real Auto-trade permission. The owner keeps the box on all the time once crypto is live (owner, 2026-12-16: "Yes to all"), so stop-losses and Auto-trade work while the owner is away | [Keep the box running](../deploy/devbox/README.md#keep-the-box-running) |

## What it costs

- **0x:** the free plan; Osprey adds no fee. *Not checked from here:* whether 0x adds its own fee on the BTC and ETH
  pairs. Check 0x.org/pricing; `liquidity` (below) prints any fee. If there is one, the owner decides before go-live.
  It would be paid out of each swap and shows on each fill.
- **Privy:** the free plan. *Not checked from here:* whether signers and policies are free. Check privy.io/pricing;
  if they cost money, stop and decide.
- **RPC provider:** Coinbase Developer Platform's Node free tier, or Alchemy's free plan; no card, so no bill. About
  40,000 calls a month expected (the wallet check every 5 minutes, about 10 calls a swap, the hourly check).
- **Network fees:** paid in ETH from the owner's wallet: about 0.001 to 0.05 USD a transaction. A swap is one or two
  (an approve only when needed). A swap that fails on Base still pays its fee. Keep about 5 USD of ETH.
- **Inside the price:** the pools' own fees (about 0.01% to 0.3%) and price impact; Osprey refuses a swap more than
  1% from Coinbase's price.
- **The box:** about 19 USD a month if it runs all the time (about 5 stopped). **S3 backups:** a few cents a month,
  only if turned on. **The independent security review:** price unknown; the owner gets a quote.

## What Osprey's key can and can't do

Plainly, because this is what a break-in could reach:

- **Can:** approve an exact amount of USDC or a traded coin's token (WETH, cbBTC...) to 0x's AllowanceHolder, and
  run 0x swaps through it, on Base, with no ETH sent. Privy's policy caps each approve (110 USD of USDC; each coin 4 times the swap cap at the
  policy's price) and each 24 hours (1,100 USD of USDC; each coin 4 times the coin cap). Osprey's own caps sit inside
  those: before it signs an approve, Osprey adds up what it approved of that token in the last 24 hours (every try,
  from its own sign log; USDC and every coin alike) and stays under 95% of that token's day limit (a buy is refused,
  a sell waits). That check doesn't depend on Privy's 24-hour sum, so each token's day cap holds even if Privy
  counted its grouped sum differently from what its docs imply ([below](#the-day-limit-per-token)). The hourly check warns once a day when a
  coin's price is under half the policy's price: then make [a new policy](#a-new-policy).
- **Can't:** send a plain transfer, move ETH, sign messages, export the wallet's key, change the policy (its owner key
  is not on the box) or add or remove signers. Privy denies everything the policy doesn't allow.
- **A stolen box** holds the App Secret and Osprey's key. Privy can't see where a 0x swap's coins end up (that is
  inside 0x's data), so a thief could steer swaps to themselves, up to the policy's limits a day. With the wallet
  kept near the caps (about 500 USD), that is about all of it. Hence: keep the wallet near the caps, not more.
- **The box also serves the web app** the owner signs into. A stolen box could serve a look-alike turn-on or send
  screen, or its own signer or policy ID, and ask the owner's own key to approve it in Privy's window. After a
  suspected break-in, never approve a Privy window from the box's app ([the incident checklist](#the-incident-checklist)).
- **The owner's own key** (the Privy login) is separate. Osprey never has it; Send USDC out and Export key use it in
  Privy's own window.
- *Not checked from here:* that a policy owned by a key quorum can't be changed with the App Secret alone. If it
  can, the policy guards against bugs only, not a break-in.

## Setup and the check

Setup is in [deploy/devbox/README.md](../deploy/devbox/README.md#real-money-for-crypto-owner-only): the Privy
dashboard (TEE mode, signers on, the `osprey-signer` and `osprey-policy-owner` keys, the App Secret), the 0x key, the
RPC URL, the install (it asks for each secret on the screen and starts in a dry run), `privy-policy.sh`, the check,
funding and turning it on. Then:

**The check** (any time; nothing is bought, sold or approved):

```sh
cd /opt/osprey/src && sudo docker compose exec api python -m osprey_api.realcrypto.check
```

Every line must say OK. Before crypto is first turned on, two lines say SKIP (Osprey's key isn't on the wallet yet).
What a FAIL means:

| Line | FAIL means | Do |
|---|---|---|
| Settings | something in `.env` is missing or wrong (it names the setting, never a value) | Fix `.env`, run the install again |
| Base mainnet | the RPC isn't answering, or isn't Base mainnet | Check the RPC URL and the provider's status page |
| USDC and each coin traded (e.g. BTC (cbBTC)) | a coin's contract on Base isn't what Osprey expects (no code, other decimals or symbol) | Don't turn crypto on. Take that coin out of `REAL_MONEY_CRYPTO_COINS`, make [a new policy](#a-new-policy), and tell the session (the list may be wrong). For USDC, BTC or ETH: stop |
| 0x Settler registry | 0x's registry has paused Settler, or can't be read | Wait (0x pauses during incidents); [below](#0x-moves-or-pauses-settler) |
| 0x price | no quote, or 0x's price is more than 1% from Coinbase's | Check the 0x key; try again later |
| Privy | Osprey's key, the wallet or the policy isn't right (the line says which) | Follow what the line says; for the policy, [a new policy](#a-new-policy) |
| Policy refusal | Privy did NOT refuse a call Osprey never makes | **Stop at once:** [turn it off](#turning-it-off) and read [the incident checklist](#the-incident-checklist) |

The last line sends one 0 USD call to a random address with Osprey's key: Privy must refuse it. It runs only once
Osprey's key is on the wallet.

<a id="choosing-the-coins"></a>**The liquidity check, which chooses the coins** (reads Base and 0x prices only, nothing
signed; needs `ZEROX_API_KEY` and `BASE_MAINNET_RPC_URL`):

```sh
cd /opt/osprey/src && sudo docker compose exec api python -m osprey_api.realcrypto.liquidity
```

For each of the 35 coins it first reads the token's contract on Base: a coin whose `decimals()` or `symbol()` differ
from the file is refused (FAIL, and 0x isn't asked). cbXRP, cbDOGE, SOL and ENA matter most: no source showed their
decimals (expected 6, 8, 9 and 18). Then it compares 0x's price with Coinbase's for 100 and 500 USD buys and sells
(each within 0.5%) and prints any 0x fee. A coin passes when its contract checks out and all four of its lines pass.
The last line is the setting, for example:

```
REAL_MONEY_CRYPTO_COINS=ETH,BTC,AERO,LINK
```

1. In the app, turn crypto off.
2. Copy that line into `/opt/osprey/.env` (replace any earlier one). Only these coins trade. Leaving it out means BTC
   and ETH only. If no coin passes there is no line: keep crypto off. You may leave a passing coin out; never add one
   that didn't pass.
3. Make [a new policy](#a-new-policy) (the policy lists exactly the coins traded), turn crypto on and run the check.

A coin whose price is too small or too large for the policy's limits fails here too ("Osprey's Privy policy can't
limit ..."), so it never reaches the line. Reference prices keep 6 significant figures (0.000412345 for a coin under a
cent), never fewer than the cents.

<a id="the-day-limit-per-token"></a>**Before trading coins beyond BTC and ETH: the day limit per token.** Privy's policy
holds each token's 24-hour approvals in one shared sum grouped by token; Privy's docs imply, but don't say, that a rule
reads its own token's bucket. A live test that Privy refuses one more approve of a token past its day limit while
another token is still allowed **can't be done from the app**: Osprey's own check stops every approve at 95% of the
day limit, before Privy's limit is reached, and a test-only way for Osprey's key to sign past that would itself be a
new way to sign. So Osprey's own check, not Privy's, is what holds the day cap per token (tested with a Privy that
puts each request in a bucket of its own). Privy's sum stays as a second line that can only refuse sooner if Privy
reads it differently: a swap Privy refuses turns crypto off ([Privy refused a swap](#privy-refused-a-swap-or-another-coin-left-the-wallet)),
and then tell the session.

Run it again before adding coins later: liquidity on Base moves. A coin taken out stays readable in the wallet (its
balance is still reconciled while the wallet or Osprey's books hold any), but Osprey no longer trades it, not even to
sell: the policy no longer lists it, so a sell is refused with "To sell it, add <coin> back to
REAL_MONEY_CRYPTO_COINS and make a new Privy policy". **Sell a coin before taking it out**, or to sell it later, add it
back (it must still pass the check), make [a new policy](#a-new-policy), sell, then take it out again.

## The dry run

With `REAL_MONEY_CRYPTO_DRY_RUN=1` (how the install starts it), everything runs up to a checked 0x quote, and nothing
is signed or booked. Run it for about a day:

1. Crypto on (Real money, Account, Real money (crypto), type REAL MONEY, allow Osprey's key in Privy's window). Run
   the check: every line OK.
2. Make a few small hand trades, approve a strategy's trade, and let a recurring buy or Auto-trade run.
3. In Activity, each one says "Dry run: would buy ..." or "would sell ...". If one ends "Not traded" with a quote or
   price problem instead, stop and tell the session: it means 0x's answers don't decode as expected, and every real
   swap would stop the same way (safely).
4. Check Your wallet on Base: the balances match the books, and ETH for fees isn't low.
5. Check the RPC provider's dashboard: no errors or limits hit.

## Go live: the first 5 USD swaps

1. In Real money mode: Pause everything (Account) and revoke Auto-trade, so the dry run's strategies, rules and
   recurring buys don't start trading real money before the first hand swap.
2. On the box: `sudo nano /opt/osprey/.env`, set `REAL_MONEY_CRYPTO_DRY_RUN=0`, save, then
   `cd /opt/osprey/src && sudo docker compose up -d api`. Crypto turned on during the dry run turns itself off at this
   start (inbox: "The dry run ended, so it was turned off"): turn it on again and type REAL MONEY.
3. Trade, Buy 5 USD of BTC, Review, Confirm. It shows Sending, then Done with a BaseScan link. Check on BaseScan: an
   approve (the first time) and a swap from the owner's wallet, and the fill in Activity with the network fee. Osprey
   reads each mined swap back from Base and turns crypto off if one isn't the transaction its key signed, at the
   transaction number Osprey set.
4. Sell it all the same way.
5. Resume (Account). A 5 USD recurring buy in Approve mode: approve it when it comes. Then the same in Auto.
6. If wanted, grant Auto-trade in Real money mode (Account): the coins traded only, its caps never above Osprey's.
7. Only then add money, up to about 100 USD in all, until the owner decides on the security review (decision 5).

## Day to day

- **Your wallet on Base** (Account) shows the balances, ETH for fees, and whether the wallet matches the books
  (checked every 5 minutes while no swap is on its way).
- **The inbox** says when a swap fails or gets stuck, the wallet is short, ETH for fees is low (once a day), a coin's
  price is under half the policy's, or crypto was turned off and why. These alerts are also copied to the owner's own
  inbox (Demo's), and while Demo shows, a red dot on Real and a "Real money needs you" row in Account say when unread
  messages or trades to approve wait on the real book.
- **Money in:** send USDC, ETH or the coins to the wallet on the Base network. Within about 5 minutes it shows as
  "Received on Base" and goes to free cash or coins. Coins sent in have no purchase price in Osprey, so take profit
  and trailing stop leave them alone.
- **Money out:** Send USDC out (Your wallet on Base) takes it from free cash; it shows as "Sent from Base". For WETH or
  cbBTC, sell them first, or use Export key. Taking out money that strategies or rules hold makes the wallet
  [short](#the-wallet-is-short).

## Turning it off

Four ways, from the gentlest:

1. **In the app:** Real money, Account, Real money (crypto), off. Queued swaps are cancelled (strategies' trades catch
   up when it is back on), a swap already sent is still followed and booked, nothing is sold, and the app removes
   Osprey's key from the wallet.
2. **On the box, without the app:**

   ```sh
   sudo bash -c 't=$(sed -n "s/^ADMIN_TOKEN=//p" /opt/osprey/.env); curl -fsS --noproxy "*" -X POST -H "Authorization: Bearer $t" http://127.0.0.1:8000/api/admin/real-money/crypto/off'
   ```

   It answers `{"ok":true,"turnedOff":1}` and puts a note in the inbox. The same as the app, except Osprey's key stays
   on the wallet (unused while off): remove it later in the app (the "Remove Osprey's key" card) or in Privy. The
   admin can't turn it on.
3. **The kill switch** stops every trade for everyone, Demo too, until it is turned off again:

   ```sh
   sudo bash -c 't=$(sed -n "s/^ADMIN_TOKEN=//p" /opt/osprey/.env); curl -fsS --noproxy "*" -X POST -H "Authorization: Bearer $t" -H "Content-Type: application/json" -d "{\"on\":true}" http://127.0.0.1:8000/api/admin/kill-switch'
   ```

   (`{\"on\":false}` turns it off.) Swaps already sent are followed; nothing new is signed.
4. **In Privy's dashboard** (works even if the box is lost): delete the `osprey-signer` authorization key. Nothing
   can sign with it again; the next hourly check turns crypto off. *Not checked from here:* the exact menus, and
   whether a signer can also be removed from one wallet there.

Stopping the box (EC2, Stop) also stops everything automatic; nothing is sold.

## When something goes wrong

### The wallet is short

The wallet holds less than the books (money left outside Osprey, beyond free cash). Every real trade is refused,
automatic trading pauses, and the inbox says so once. Either send the missing coins back to the wallet, or stop the
strategy or rule whose money left (its money goes back to free cash, and the next check takes the gap from there).
When Your wallet on Base says it matches the books again, resume in Account (it doesn't resume by itself).

### A swap with no answer (unknown or stuck)

- **Osprey handles most of it.** If Privy's answer is lost, Osprey asks again with the same key (Privy answers, it
  doesn't send twice). Any later answer from Privy, a refusal included, then counts as "maybe sent": the chain
  decides. Once the wallet's next transaction number has moved, the swap is found by its hash or the wallet's records
  and booked; if another transaction used that number, the swap ends as **unknown** and is never sent again (the
  wallet check keeps looking for it for a day, and books it if it ran after all).
- **Never signed twice.** Osprey signs each step of a swap once. If nothing happened on Base for 10 minutes after a
  signing with no clear answer, the swap ends as unknown and the wallet's queue goes on. It is not signed again,
  because nothing can prove from here that Privy would put a second signing at the same transaction number (if it
  didn't, both could run). If it runs later, the wallet check books it; if it ran at a different transaction number
  than Osprey set, it is booked and crypto turns off.
- **A price gap:** 0x's price more than 1% from Coinbase's (a sell may be up to 5% better) stops a swap before it is
  signed. A rule tries again each minute the first 5 times in a UTC day, then every 15 minutes while the gap lasts;
  the inbox says so once a day.
- **Unknown** swaps are not tried again by strategies, rules or recurring buys for a day, since they may have run;
  after a day without them on Base, a strategy's trade is owed again.
- **Read back:** each mined swap's transaction number, sender and data must be the ones Osprey signed. If not, crypto
  turns off ("A swap on Base wasn't the transaction Osprey's key signed"): follow
  [the incident checklist](#the-incident-checklist).
- **Stuck:** a transaction pending on Base for 30 minutes. The inbox says so once; Osprey keeps checking, and the
  wallet's other swaps wait. Open the swap's BaseScan link (or the wallet's) and look:
  - a transaction from the wallet marked Pending: wait;
  - the RPC provider is down (its status page): wait, or put another provider's URL in (below);
  - nothing at all after a few hours: turn crypto off (queued swaps are cancelled; this one is still followed) and
    tell the session the swap's time and the BaseScan link. Don't send anything from the wallet meanwhile (the app's
    Send waits too), and don't change the database by hand.
- While a swap is unresolved, Your wallet on Base may show a difference (drift); nothing is booked twice.

### 0x moves or pauses Settler

0x deploys new Settler contracts often. Osprey reads the current one (and the one before) from 0x's on-chain registry
every 10 minutes and accepts only those, so a normal move needs nothing. If 0x pauses Settler, swaps wait (the check
says FAIL on the registry) and go on when 0x resumes; one that waits past its deadline expires, and a strategy's trade
catches up later. If 0x ever announces a new AllowanceHolder address, turn
crypto off: that needs a code change and a new policy, never a hand edit.

### Privy refused a swap, or another coin left the wallet

Either turns crypto off at once, with an inbox note. Osprey's caps and its own 24-hour sums sit inside the policy, so
a refusal means a bug or a break-in, and a swap that took any other coin out of the wallet should never happen. Follow
[the incident checklist](#the-incident-checklist) before turning it back on.

### The hourly check turned crypto off

Its inbox note says why: the wallet changed, Osprey's key or its policy changed, the policy no longer matches the caps,
a coin's contract or the chain is wrong. Fix that, run the check (every line OK), then turn it on and type REAL MONEY
again. Privy or Base merely not answering doesn't turn it off: the check tries again in 5 minutes, and nothing is
signed meanwhile.

### Little ETH for network fees

Below 0.0005 ETH, swaps are refused. Send ETH to the wallet on the Base network (about 5 USD lasts a long time).

## A new policy

Needed when a cap changes (`REAL_MONEY_CRYPTO_MAX_TRADE_USD`, `_MAX_TOTAL_USD`, `_MAX_DAY_USD`) or the coins change:
the policy must match them exactly, or crypto turns off at the next check. Also worth doing when BTC or ETH has
halved or doubled since the policy was made (its prices show on the check's "Osprey's Privy policy" line): the coin
limits are counted in coins at that price, so after a big rise they are looser than intended.

1. In the app, turn crypto off.
2. On the box, change the caps in `/opt/osprey/.env` if needed (plain numbers; each swap cap at most the total and
   day caps).
3. `sudo bash /opt/osprey/src/deploy/devbox/privy-policy.sh`, type MAKE. It first starts the API from `.env` as it
   is now (so the policy is made from the new caps), then saves the new `PRIVY_POLICY_ID` and restarts the API.
4. In the app, turn crypto on (type REAL MONEY, allow Osprey's key with the new policy).
5. Run the check: every line OK. The old policy stays in Privy unused.

The policy has one 24-hour sum (a Privy "aggregation") for every token, grouped by token, so each token keeps its own
day limit; Privy allows at most 10 aggregations an app, so one per token would not fit 35 coins. Each new policy makes
one more aggregation: after about 9 policies, delete old aggregations in Privy's dashboard (Policies, Aggregations)
that no policy in use refers to, or `create` fails. A policy made before 2026-12-16's coin update (one aggregation per
token, reference prices in its name) isn't recognised any more: make a new one before turning crypto on.

## Rotating keys

Once a year, or at once if a key may have been seen by anyone. Only `/opt/osprey/.env` holds them. To replace one,
delete its line (`sudo nano /opt/osprey/.env`), run the install again (it asks for it on the screen), then run the
check.

- **Osprey's key (`osprey-signer`):** turn crypto off in the app (removes the key from the wallet). In Privy, create
  a new authorization key. Replace both `PRIVY_AUTH_KEY` and `PRIVY_AUTH_KEY_ID`. Delete the old key in Privy. Turn
  crypto on (adds the new key with the same policy). The policy doesn't change.
- **The Privy App Secret:** in Privy's dashboard make a new one, replace `PRIVY_APP_SECRET`, then delete the old one.
  *Not checked from here:* whether Privy keeps two secrets at once; if not, crypto can't reach Privy for the few
  minutes in between (it waits, nothing is signed).
- **The 0x key** (`ZEROX_API_KEY`) and **the RPC URL** (`BASE_MAINNET_RPC_URL`): make a new one in their dashboards,
  replace, then delete the old one.
- **The admin and engine tokens:** delete the line and run the install: it makes a new one.

## Backups and restore

The database is copied every night (deploy/devbox/README.md, [Backups](../deploy/devbox/README.md#backups)). It holds
the books, strategies, rules and Activity; the coins themselves are on Base.

- **Prove a copy restores** (once after setup, and after big changes):
  `sudo bash /opt/osprey/src/deploy/devbox/backup.sh test`. It restores the newest copy into a scratch database,
  counts a few tables and deletes it. The real database isn't touched.
- **Restore over the real database** (only after a real loss):
  1. `sudo ls /opt/osprey/backups` and pick the copy.
  2. `sudo bash /opt/osprey/src/deploy/devbox/backup.sh restore /opt/osprey/backups/osprey-<time>.dump`, type
     RESTORE. It holds the chosen copy aside, copies the database as it is first, sets the dry run (nothing is
     signed afterwards), stops everything, restores and starts again.
  3. In the app, turn crypto off. Wait about 20 minutes: the wallet check books what changed on Base since the copy
     as "Received on Base" or "Sent from Base" (swaps made since then show this way, not as trades; BaseScan has
     them all).
  4. Check Activity and Your wallet on Base. Then set `REAL_MONEY_CRYPTO_DRY_RUN=0`, restart the API and turn crypto
     on again.

## The incident checklist

For a transaction nobody expected on BaseScan, Privy refusing a swap, another coin leaving the wallet, a key that may
have leaked, or a box that may be broken into. Once a break-in is suspected, **don't open or log in to the box's web
app** (http://localhost:8000) and never approve a Privy window from it: the box serves that app, so a thief could
change what it asks you to approve.

1. **Cut Osprey's key off first:** delete the `osprey-signer` key in Privy's dashboard (works even if the box is
   lost). If the box is trusted, turning crypto off in the app is enough.
2. **Move the money from a build the owner trusts, never from the box:** close the Session Manager port forward
   (so nothing reaches the box), then on the owner's own computer, from a clean checkout of the repo,
   `pnpm install`, `cd apps/mobile && npx expo start --web` and open http://localhost:8081 (already a Privy allowed
   domain). With no Osprey server to reach, the app shows that it can't reach Osprey and, once logged in with Privy,
   offers **Export your wallet's key** (Privy's own window). (In REAL MONEY mode, Your wallet on Base also offers
   Export key when the server doesn't answer.) Import the key into a wallet app the owner trusts and move
   USDC, WETH and cbBTC to the owner's own Coinbase account on Base. The owner's own key works whatever happened to
   the box.
3. **Then stop the box** (EC2, Stop) if it may be in someone else's hands.
4. **Rotate:** the App Secret, Osprey's key, the 0x key, the RPC URL and the admin and engine tokens
   ([above](#rotating-keys)).
5. **Keep the record:** make a database copy (`backup.sh`), note the times and BaseScan links, and look at Activity
   and the API's log (`sudo docker compose logs --since 24h api`; keys and the owner's DID never appear there).
6. **Tell the session** what happened, with those links.
7. **Turn on again only once the cause is found** and the check says OK on every line.

## Before any customer

Out of scope now; all of it before anyone but the owner uses real money:

- a lawyer: money transmission, whether a server key that can sign is "control" of customers' money, and adviser
  rules for strategies and Auto-trade;
- OFAC screening and blocking where it isn't allowed;
- the independent security review (`infra/PROD.md`);
- a production Privy app (new logins and wallets for everyone, the owner too);
- the prod AWS account, with the signing key in KMS or Secrets Manager and the web app hosted apart from the API;
- a restore proven on prod, push or email alerts (today the inbox only), and the phone build for real money.

## Not checked from here

No real key exists in the build, so these were never tried against the real services. Each fails closed (refuses,
holds or turns crypto off) until the owner's check, dry run and first 5 USD swaps show it works. The dry run signs
nothing, so it shows none of Privy's sending.

- **0x:** the quote's field names, and whether its transaction data decodes exactly as Osprey checks it (if not,
  every swap stops before signing); any fee on the free plan.
- **Privy:** the key format (`wallet-auth:` and base64), the user-by-DID lookup, that a nonce Osprey sets is used
  as is (read back from every mined swap: a mismatch turns crypto off; nothing relies on it, since a step is never
  signed twice), that a repeated idempotency key answers the first result, the policy's aggregation path and how it counts (one aggregation grouped by the transaction's `to`: that a rule reads
  the bucket of its own token; if Privy summed every token together, approvals would be refused sooner, never allowed
  more),
  the field names in the policy's conditions, the refusal code (`policy_violation`), the wallet's owner field,
  pricing, and the dashboard menus named here. In the app: that `addSigners` adds exactly Osprey's key and that
  `removeSigners` removes it.
- **The RPC provider:** whether its free tier allows the 500-block log searches Osprey uses (if not, an unknown swap
  stays held; lower `chain.LOG_SPAN`), and whether receipts carry the L1 fee (if not, the wallet check shows the
  small difference).
- **Backups:** the copy to S3 (the box's AWS CLI in Docker with its role).

## CLAUDE.md rule 3

CLAUDE.md rule 3 (test money only) names real-money crypto as its second exception, beside the owner's real-money
stock account. It was added with the owner's OK (2026-12-16: "Yes to all"), quoting the owner's words above.
