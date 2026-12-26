# Real money for crypto: the owner's runbook

How to set up, run, stop and recover real-money crypto. Today the owner only: nobody else has crypto in the app until
`REAL_MONEY_CRYPTO_INVITED_DIDS` lets customers in ([Before any customer](#before-any-customer)).

- **What it is:** buying and selling coins on Base against USDC (the cash), on Base mainnet (chain 8453), from each
  person's own Privy wallet. The coins: BTC (held as cbBTC) and ETH (held as WETH), and any other of the 35 in
  `packages/shared/real-coins.json` (XRP as cbXRP, AERO, SOL...) that passed [the coin check](#choosing-the-coins).
- **How a swap works:** Osprey's key (`osprey-signer`) signs an order through Privy: sell exactly this, for at least
  that, paid into this same wallet, within 90 seconds. CoW Protocol's traders compete to fill it, and the best offer
  wins. An order nobody fills moves nothing. Hand trades, approvals, Osprey mixes, Your own mix, rules, recurring buys,
  catch-ups and Auto-trade all work this way.
- **The lock:** Privy holds Osprey's policy and refuses everything else, so even someone who broke into the server
  couldn't have coins sent anywhere but the person's own wallet ([what the key can do](#what-ospreys-key-can-and-cant-do)).
- **The owner's OK** (2026-12-16): "I want real money in crypto as wel", "We want to get to production ready so do what
  gets us there no shortcuts". For customers (2026-12-26): "alright we need to build it all!"
- **Status (2026-12-26):** built. The owner's wallet and settings passed the check. Privy signed the right order and
  refused eight wrong ones on the box, and CoW took Osprey's order format. No swap with real money has been made yet.
- **Where:** the dev box, on the web. The owner's own crypto works only through the port forward
  (`http://localhost:8000`): the API refuses it (403 `real_money_local_only`) from the public address, unless the owner
  is on the invite list too. Invited customers' works from the public address. The phone app has no real money.
- **Not here:** crypto in a person's own connected Coinbase is a separate book with no wallet, key or policy. It uses the
  same `REAL_MONEY_CRYPTO_*` caps, counted on their own, and the same dry run. See
  [architecture.md](architecture.md#connecting-your-own-broker-through-snaptrade-built-the-owner-only-until-snaptrade_forall).
- **Setup:** [deploy/devbox/README.md](../deploy/devbox/README.md#real-money-for-crypto-owner-only). **How it works:**
  [architecture.md](architecture.md). **Outside services:** [third-party-services.md](third-party-services.md).

## Decided (the owner can change any)

| # | Decided | To change it |
|---|---|---|
| 1 | **Consent:** the owner's words above; CLAUDE.md rule 3 names real-money crypto as its second exception ([below](#claudemd-rule-3)) | Edit rule 3 |
| 2 | **A separate real book** for each person: its own account starting at $0, with its own limits, pause, Activity and inbox, on the app's Crypto side | Not a setting |
| 3 | **Coins:** only those `REAL_MONEY_CRYPTO_COINS` lists can be bought; unset, BTC and ETH. Any coin on Osprey's list that someone holds can always be sold. Strategies whose coins aren't all bought can't run on real money | [A new policy](#a-new-policy); a coin not in the file needs code |
| 4 | **Go live slowly:** 5 USD swaps first, then at most about 100 USD in the wallet until the security check ([Before any customer](#before-any-customer)) | The owner's call |
| 5 | **Free plans only, no card:** Privy's free plan and a free RPC provider. CoW has no plan: its fee is inside each swap | [What it costs](#what-it-costs) |
| 6 | **Caps, for each person:** 100 USD a swap (a hand buy over it is refused, an automatic one cut, a sell split into swaps of at most 100 USD so a stop-loss sells everything); 500 USD in coins; 1,000 USD traded a UTC day; never more than 1.5% (and 5 cents for the network) under Coinbase's price. Sells are never blocked by the caps | `.env`; the cap on a swap also needs [a new policy](#a-new-policy) |
| 7 | **Preset protection:** the first time crypto is turned on, a 10% daily and 20% weekly loss limit on that book. They pause automatic trading and sell nothing. While paused, stop-losses and take-profits don't fire either; a sell already under way still finishes | Crypto, Account, Limits |
| 8 | **One signing path:** Osprey's key signs every real swap, after the person's tap (Confirm, or Approve) or under their real Auto-trade permission. The box stays on all the time once crypto is live | [Keep the box running](../deploy/devbox/README.md#keep-the-box-running) |

## What it costs

- **CoW Protocol, inside each swap:** 0.02% of it, half of whatever the trade beat CoW's own quote by, and the network
  fee (a few cents on Base). Osprey shows the total as the trade's fee and adds none of its own. The first 5 USD swaps
  show the real numbers.
- **One-time setup of a coin:** the first buy of each coin approves it (and the first of all, USDC): a network fee of
  about a cent or less each, taken out of the wallet's USDC. Nobody needs ETH.
- **Privy:** free up to 499 people a month. **RPC provider:** a free tier, no card, so no bill.
- **The box:** about 19 USD a month running all the time. **The outside security check:** the owner gets quotes.

<a id="what-ospreys-key-can-and-cant-do"></a>
## What Osprey's key can and can't do

Plainly, because this is what a break-in could reach. Privy checks every request against the policy:

- **Can:** sign an order at CoW that sells at most 110 USD of USDC for a coin bought today, or sells a coin on Osprey's
  list for USDC. Both only when the order pays the very wallet it comes from. And approve those coins to CoW's relayer
  (the contract that moves them, only for orders the wallet signed), with no ETH.
- **Can't:** send coins or ETH anywhere, pay another address, approve anyone else, sign any other message, export the
  wallet's key, change the policy (its owner key is not on the box) or add signers.
- **What is left:** Privy can't judge a price. Someone with the server's keys could make orders at bad prices, and the
  caps on a day are Osprey's own, so they wouldn't hold. The coins would still come back to the same wallet, through
  CoW's auction, where approved traders outbid each other. Keep the wallet near the caps until the security check.
- **The box also serves the web app** people sign into. A stolen box could serve a look-alike screen and ask the
  person's own key to approve something in Privy's window. After a suspected break-in, never approve a Privy window
  from it ([the incident checklist](#the-incident-checklist)).
- **Each person's own key** (their Privy login) is separate, and Osprey never has it. Withdraw is signed with it from
  the person's own browser; Export key shows it in Privy's own window.

## Setup and the check

Setup is in [deploy/devbox/README.md](../deploy/devbox/README.md#real-money-for-crypto-owner-only). **The check** can be
run at any time; nothing is bought, sold or approved:

```sh
cd /opt/osprey/src && sudo docker compose exec api python -m osprey_api.realcrypto.check
```

Every line must say OK. Before crypto is first turned on, two say SKIP (Osprey's key isn't on the wallet yet), and the
last one does while the wallet holds no USDC (Privy looks at its fee before the policy). What a FAIL means:

| Line | FAIL means | Do |
|---|---|---|
| Settings | something in `.env` is missing or wrong (it names the setting, never a value) | Fix `.env`, run the install again |
| Base mainnet | the RPC isn't answering, or isn't Base mainnet | Check the RPC URL and the provider's status page |
| USDC or a coin | its contract on Base isn't what Osprey expects | Take the coin out of `REAL_MONEY_CRYPTO_COINS`, make [a new policy](#a-new-policy) and tell the session. For USDC, BTC or ETH: stop |
| CoW Protocol | its contracts aren't the ones Osprey signs for | Leave crypto off and tell the session: it needs code and a new policy |
| CoW price | no price, or too far from Coinbase's | Try again later; swaps wait or end untraded meanwhile |
| Privy | Osprey's key, the wallet or the policy isn't right (the line says which) | Follow what the line says; for the policy, [a new policy](#a-new-policy) |
| An order that pays someone else; An approval of someone else | Privy did NOT refuse something its policy must refuse | **Stop at once:** [turn it off](#turning-it-off) and read [the incident checklist](#the-incident-checklist) |

<a id="choosing-the-coins"></a>**Choosing the coins.** `deploy/devbox/privy-policy.sh` does it: it reads each coin's
contract on Base (its symbol and decimals must match Osprey's list) and compares its price at CoW with Coinbase's. A
coin within 1% passes; one further off, or with no price, has too few people trading it. The coins that pass become
`REAL_MONEY_CRYPTO_COINS`. The first time it looks at all 35, later at the ones traded now. To see all 35 without
changing anything:

```sh
cd /opt/osprey/src && sudo docker compose exec api python -m osprey_api.realcrypto.liquidity
```

On 2026-12-26, 8 of the 35 had no fair price: KAITO, SNX, GRT, COMP, SUSHI, ZRX, CTSI and BTRST.

## Go live: the first 5 USD swaps

`REAL_MONEY_CRYPTO_DRY_RUN=1` (how the install starts) runs everything up to the order and signs nothing; Activity says
"Dry run: would buy ...". To trade for real:

1. On the box: set `REAL_MONEY_CRYPTO_DRY_RUN=0` in `/opt/osprey/.env`, then
   `cd /opt/osprey/src && sudo docker compose up -d api`. Crypto turned on during a dry run turns itself off at this
   start: turn it on again and type REAL MONEY.
2. Put 10 USD of USDC in the wallet, then run the check: every line OK, the last two being Privy refusing what it must
   refuse. A SKIP on the last one means the USDC isn't there yet. Don't trade before both say OK.
3. Trade, buy 5 USD of BTC, Review, Confirm. It shows Sending, then Done with a BaseScan link: the first time an
   approval or two, then the swap. Compare the fill in Activity with BaseScan.
4. Sell it all the same way.
5. Then a 5 USD recurring buy in Approve mode, then in Auto. If wanted, grant Auto-trade (Account).

## Day to day

- **Crypto** (Account, Osprey, Crypto) is the one page for real crypto: the switch, Deposit, Withdraw, the balances and
  whether they match the books (checked every 30 seconds while the app is open, else every 5 minutes, while no swap is on its way), the history and Export key.
- **The inbox** says when a swap fails or gets no answer, the wallet is short, or crypto was turned off and why. These
  alerts also go to the inbox on the Stocks side, where a red dot on Crypto says when something waits.
- **Money in:** Account, Osprey, Crypto, Deposit. Add money there pays by bank or card in Privy's window and delivers
  USDC; the partner's fee shows before you pay. It needs **card onramps** switched on once in Privy's dashboard (Funding
  page): cards, and US bank payments through Stripe, not in New York. (The page's own "bank transfer" needs a business
  account with Bridge; not used.) The page then says what is known of the payment ([below](#a-payment-by-bank-or-card)).
  Or send USDC or the coins to the wallet on the **Base** network. About a minute later (with the app open) it shows as "Received on Base"
  and goes to free cash or coins. Coins sent in have no purchase price in Osprey, so take profit and trailing stop leave
  them alone.
- **Money out:** Withdraw (Account, Osprey, Crypto) sends USDC from free cash to an address on Base; it shows as "Sent from
  Base". Privy takes the network fee, usually about a cent, out of the same USDC (10 cents always stay for it), so no
  ETH is needed. Sent to your own Coinbase account, it can be withdrawn to your bank there: that is the way to a bank
  today, as Privy pays banks directly only for a business signed up with its partner Bridge. For a coin, sell it first,
  or use Export key. Taking out money that strategies or rules hold makes the wallet [short](#the-wallet-is-short).
- **What every trade shows first:** its fees, "Powered by CoW Protocol" and a link to CoW's terms, also when crypto is
  turned on and when Auto-trade is allowed. CoW's terms for apps ask for all three (cow.fi/legal/integrator-terms,
  3.3), so they are never folded away (`SwapTerms` in the app).

## A payment by bank or card

Osprey takes no part in the payment: Privy's partner (Stripe) does, and all Osprey sees for itself is USDC reaching the
wallet on Base. So Deposit keeps the last payment on the device, from the moment the window opens, and says which of
these it is:

| The page says | What it means |
|---|---|
| Did your payment go through? | The page was closed or reloaded with the window open, or Privy gave up asking the partner (it stops after 10 minutes). The payment may still go through |
| Payment sent, not confirmed yet | Privy's `submitted`: the window was closed before the partner confirmed it. Bank payments can take days |
| Payment confirmed | Privy's `confirmed`: the partner has the money. The USDC isn't on Base yet |
| $23.72 arrived | USDC reached the wallet after the payment began, and is in the books |

A cancel or a sure failure forgets the payment. While one is out, paying again asks first. Two limits: Privy can't be
asked about an old payment, so a doubtful one is checked with the bank or card, or on BaseScan (linked there); and any
USDC that comes in counts as an arrival (two payments that land between two looks are one), so "Keep waiting" is
there for money that was something else or not all of it. The kept payment is on one device only.

**Counted once.** The server books what the wallet holds beyond the books, at one block, under the account's lock. So
reading the same money again, a crash before saving or a restart books it once, net of the partner's fee. A read from a
node that is behind the last read, or the last swap, is dropped (`tests/test_real_reconcile.py`).

### Try it in test mode (not run yet)

Stripe's test mode moves no real money, and only the owner's account gets it. It needs card onramps on in Privy's
dashboard. One paste in Session Manager turns it on:

```sh
cd /opt/osprey/src && sudo sed -i '/^REAL_MONEY_CRYPTO_DEPOSIT_TEST=/d' /opt/osprey/.env && echo REAL_MONEY_CRYPTO_DEPOSIT_TEST=1 | sudo tee -a /opt/osprey/.env && sudo docker compose up -d api
```

Then Deposit says "Test mode" and the button "Test a payment". Use an amount under 200 USD, a US phone number, code
`000000`, card `4242 4242 4242 4242`, any three digits and any date to come. Try a payment that finishes, one closed
early and one cancelled. To turn it off, run the same paste with `=0` in place of `=1`: while it is on, the owner can't
add real money by bank or card.

Write down what the window showed. Nothing arrives on Base in test mode, so arrival is the pilot's to show.

| Date | Tried | Wallet shown | Network and coin | Paid, fee, USDC | What Deposit said |
|---|---|---|---|---|---|
| | finishes | | | | |
| | closed early | | | | |
| | cancelled | | | | |

### The owner's pilot, bank to bank (not run yet)

Real money, small, once the first 5 USD swaps are done. Dollars get back to a bank only through an exchange account of
the person's own, such as Coinbase: the Deposit page says so before they pay.

| Step | Date and time | Amount in | Fee | Amount out | Took | Link |
|---|---|---|---|---|---|---|
| 1. Deposit by bank or card | | | | | | |
| 2. Buy BTC | | | | | | |
| 3. Sell it | | | | | | |
| 4. Withdraw USDC to Coinbase, on Base | | | | | | |
| 5. Coinbase pays the bank | | | | | | |

### Not part of this

Separate pieces of work, neither built nor promised: linking a bank once and using it again, and deposits that repeat by
themselves. Trading in a connected Coinbase account is a different path and proves nothing about this one.

## Turning it off

Four ways, from the gentlest:

1. **In the app:** Account, Osprey, Crypto, Turn off crypto. Queued swaps are cancelled (strategies' trades
   catch up when it is back on), an order already placed is still followed and booked, nothing is sold, and the app
   removes Osprey's key from the wallet.
2. **On the box, without the app:**

   ```sh
   sudo bash -c 't=$(sed -n "s/^ADMIN_TOKEN=//p" /opt/osprey/.env); curl -fsS --noproxy "*" -X POST -H "Authorization: Bearer $t" http://127.0.0.1:8000/api/admin/real-money/crypto/off'
   ```

   It answers `{"ok":true,"turnedOff":1}` and puts a note in the inbox. The same as the app, except Osprey's key stays
   on the wallet (unused while off): remove it later in the app (the "Remove Osprey's key" card) or in Privy. The
   admin can't turn it on.
3. **The kill switch** stops every trade for everyone, until it is turned off again:

   ```sh
   sudo bash -c 't=$(sed -n "s/^ADMIN_TOKEN=//p" /opt/osprey/.env); curl -fsS --noproxy "*" -X POST -H "Authorization: Bearer $t" -H "Content-Type: application/json" -d "{\"on\":true}" http://127.0.0.1:8000/api/admin/kill-switch'
   ```

   (`{\"on\":false}` turns it off.) Orders already placed are followed; nothing new is signed.
4. **In Privy's dashboard** (works even if the box is lost): delete the `osprey-signer` authorization key. Nothing
   can sign with it again; the next hourly check turns crypto off. *Not checked from here:* the exact menus, and
   whether a signer can also be removed from one wallet there.

Stopping the box (EC2, Stop) also stops everything automatic; nothing is sold.

## When something goes wrong

### The wallet is short

The wallet holds less than the books (money left outside Osprey, beyond free cash). Every real trade is refused,
automatic trading pauses, and the inbox says so once. Either send the missing coins back to the wallet, or stop the
strategy or rule whose money left (its money goes back to free cash, and the next check takes the gap from there).
When Account, Osprey, Crypto says it matches the books again, resume in Account (it doesn't resume by itself).

### A swap that ends without trading

Nothing moved; the reason is in Activity.

- **"Nobody on Base would trade it close enough to Coinbase's price":** the order ran out unfilled. A hand trade ends
  there; an automatic one tries up to 3 orders at the price then. A rule tries again each minute the first 5 times in a
  UTC day, then every 15 minutes; the inbox says so once a day. If it keeps happening with one coin, run the check of
  [the coins](#choosing-the-coins).
- **"The exchange on Base didn't take the order in time":** CoW didn't answer. Try again later.
- **"The one-time setup this coin needs didn't go through":** the approval failed. The network fee is paid in USDC
  through Privy: the wallet needs about 10 cents of USDC on top of the trade, and Privy's dashboard (Fee sponsorship)
  must list USDC on Base under Custom gas payment tokens, with Sponsor gas fees off.

### A swap with no answer

Osprey asks the chain, never CoW, what became of an order, and signs another only once the last one can no longer
fill. So no swap runs twice, whatever gets lost on the way. If Base can't say for 30 minutes, the inbox says so once;
Osprey keeps checking, and the wallet's other swaps wait. Usually the RPC provider is down: look at its status page, or
put another provider's URL in ([Rotating keys](#rotating-keys)). Don't change the database by hand.

### Privy refused a swap, or another coin left the wallet

Either turns crypto off at once, with an inbox note. Osprey's own checks sit inside the policy, so a refusal means a bug
or a break-in, and a swap that takes any other coin out of the wallet should never happen. Follow
[the incident checklist](#the-incident-checklist) before turning it back on.

### The hourly check turned crypto off

Its inbox note says why: the wallet changed, Osprey's key or its policy changed, the policy no longer matches the cap or
the coins, a contract or the chain is wrong. Fix that, run the check (every line OK), then turn it on and type REAL
MONEY again. Privy or Base merely not answering doesn't turn it off: the check tries again in 5 minutes, and nothing is
signed meanwhile.

## A new policy

Needed when the cap on a swap (`REAL_MONEY_CRYPTO_MAX_TRADE_USD`) or the coins change: the policy must match them
exactly, or crypto turns off at the next check. It holds no prices and no other cap, so nothing else needs one.

1. In the app, turn crypto off.
2. If needed, change the cap or `REAL_MONEY_CRYPTO_COINS` in `/opt/osprey/.env`. To look at all 35 coins again, delete
   the `REAL_MONEY_CRYPTO_COINS` line.
3. `sudo bash /opt/osprey/src/deploy/devbox/privy-policy.sh`, type MAKE. It checks the coins, makes the policy, saves
   both and runs the check. The old policy stays in Privy unused.
4. In the app, turn crypto on (type REAL MONEY, allow Osprey's key with the new policy).

A coin taken out can't be bought any more, but whoever holds it can still sell it.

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
- **The RPC URL** (`BASE_MAINNET_RPC_URL`): make a new one in the provider's dashboard, replace, then delete the old one.
- **The admin and engine tokens:** delete the line and run the install: it makes a new one.
- `ZEROX_API_KEY` is no longer used (swaps went through 0x until 2026-12-26): delete its line, and the key at 0x.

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
  4. Check Activity and Account, Osprey, Crypto. Then set `REAL_MONEY_CRYPTO_DRY_RUN=0`, restart the API and turn crypto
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
   offers **Export your wallet's key** (Privy's own window). (In REAL MONEY mode, Account, Osprey, Crypto also offers
   Export key when the server doesn't answer.) Import the key into a wallet app the owner trusts and move
   USDC, WETH and cbBTC to the owner's own Coinbase account on Base. The owner's own key works whatever happened to
   the box.
3. **Then stop the box** (EC2, Stop) if it may be in someone else's hands.
4. **Rotate:** the App Secret, Osprey's key, the RPC URL and the admin and engine tokens
   ([above](#rotating-keys)).
5. **Keep the record:** make a database copy (`backup.sh`), note the times and BaseScan links, and look at Activity
   and the API's log (`sudo docker compose logs --since 24h api`; keys and the owner's DID never appear there).
6. **Tell the session** what happened, with those links.
7. **Turn on again only once the cause is found** and the check says OK on every line.

## Before any customer

Customers' own real crypto is built and off (owner, 2026-12-26). Each customer trades from their own Privy wallet, on a
real book and a switch of their own, within the same caps. The one setting that lets them in is
`REAL_MONEY_CRYPTO_INVITED_DIDS` in `/opt/osprey/.env`: their Privy DIDs, or `all`. Someone taken off the list is off at
once. All of this comes before the owner sets it for anyone but themself:

- the owner's own small swaps, there and back: done 2026-12-26 (3 USD of BTC, below);
- the bank and card payment [tried in test mode](#try-it-in-test-mode-not-run-yet), then the
  [owner's pilot](#the-owners-pilot-bank-to-bank-not-run-yet) from bank to bank, both written down;
- Claude's own security pass, then the outside security check (one can cover SnapTrade too; `infra/PROD.md`);
- a production Privy app (new logins and wallets for everyone, the owner too), with USDC on Base again under Custom gas
  payment tokens;
- the prod AWS account, with the signing key in KMS or Secrets Manager and the web app hosted apart from the API;
- a way to change the coins or the cap without every customer turning crypto off and on: today a new policy needs that;
- a load test: one worker follows every wallet, and CoW takes 5 requests a second;
- OFAC screening and blocking where it isn't allowed;
- a restore proven on prod, push or email alerts (today the inbox only), and the phone build for real money.

## Not checked from here

**Seen on the owner's wallet, 2026-12-26:** 3.00 USD of BTC bought and sold again, about a minute apart, each booked from
its Trade record on Base with CoW's fee (0.01 USD each way), so the RPC provider's free tier allows the log searches too.
The one-time setup was 0.01 USD a coin. 3.00 USD out, 2.99 back, with BTC up 0.3% in between.

No real key exists in the build, so these were never tried against the real services. Each fails closed (refuses,
holds or turns crypto off) until it is seen to work.

- **Privy:** that a repeated idempotency key answers the first result. In the app: that `addSigners` adds exactly
  Osprey's key, that `removeSigners` removes it, and that Withdraw goes through with its fee out of USDC. (Seen on the
  owner's wallet on 2026-12-26, with USDC in it: the check's last two lines, Privy's policy refusing an order and an
  approval for someone else, the approval's fee being asked out of USDC. If either FAILs after a new policy, stay off.)
- **Add money:** a payment by bank or card, in test mode or for real, once switched on in Privy's dashboard (Funding
  page, card onramps). How Privy reports its end comes from its docs and the code of its web SDK (3.52.1): read both
  again when that is updated (`NOBODY_KNOWS` in `apps/mobile/src/lib/addMoney.ts`).
- **Backups:** the copy to S3 (the box's AWS CLI in Docker with its role).

## CLAUDE.md rule 3

CLAUDE.md rule 3 (test money only) names real-money crypto as its second exception, beside the owner's real-money
stock account. It was added with the owner's OK (2026-12-16: "Yes to all"), quoting the owner's words above.
