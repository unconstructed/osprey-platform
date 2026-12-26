# Osprey on the AWS dev box

The whole app: the owner's own real money ([stocks](#real-money-owner-only)
and [crypto](#real-money-for-crypto-owner-only), and [invited customers' own real-money stock
accounts](#real-money-for-invited-customers)), and a separate paper account for anyone who opens one, runs on the dev box (`infra/README.md`, Dev box) in Docker: Postgres,
the API serving the web app, and seven engines: one per crypto strategy, one for Your own mix, and engine-stocks for
the stock mixes. The box accepts no connections from
the internet; you reach it through AWS Session Manager.

**Cost:** running, about 19 USD a month; stopped, about 5 (`infra/README.md`). Stop it when you are not using it:
EC2, Instances, `osprey-dev`, Instance state, Stop. When you start it again, the app starts by itself. With real
money for crypto set up, keeping it on all the time is the owner's call: see [Keep the box running](#keep-the-box-running).

## Install or update

1. AWS console: EC2, Instances, `osprey-dev`, Connect, Session Manager, Connect.
2. Paste this and press Enter:

   ```sh
   curl -fsSL https://raw.githubusercontent.com/unconstructed/osprey-platform/refs/heads/main/deploy/devbox/install.sh | sudo bash
   ```

It gets the code into `/opt/osprey/src`, makes the engine and admin tokens once (in `/opt/osprey/.env`, readable by
root only, never shown), builds, starts everything, waits for the API and prints the next steps with the box's
instance ID filled in. The first time takes about 10 minutes, later updates about 1 to 5. Running it again is safe:
the data and tokens are kept. Another branch: `... | sudo bash -s -- <branch>`.

## Open the app on your computer

A port forward connects `localhost:8000` on your computer to the box. Privy login works there
(`http://localhost:8000` is in Privy's allowed domains).

Once, on your computer:

1. **The AWS CLI with the `osprey-dev` profile** (the computer you run Terraform from has both already). Windows:
   download and run `https://awscli.amazonaws.com/AWSCLIV2.msi`, then open a new terminal. Linux:
   `https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html`. Then run
   `aws configure --profile osprey-dev`, paste the access key you use for Terraform when it asks, and answer
   `us-east-1` for the region. The key stays on that computer: never in chat or in a file in the repo.
2. **The Session Manager plugin.**

- **Windows:** download and run
  `https://s3.amazonaws.com/session-manager-downloads/plugin/latest/windows/SessionManagerPluginSetup.exe`, then open
  a new terminal.
- **Linux** (Ubuntu or Debian; on an ARM computer use `ubuntu_arm64` instead of `ubuntu_64bit`):

  ```sh
  curl -fsSLo /tmp/session-manager-plugin.deb https://s3.amazonaws.com/session-manager-downloads/plugin/latest/ubuntu_64bit/session-manager-plugin.deb
  sudo dpkg -i /tmp/session-manager-plugin.deb
  ```

Check with `session-manager-plugin` (it says it was installed successfully).

Each time (the instance ID is printed by the install, shown in EC2, Instances, or given by
`terraform output devbox_instance_id` in `infra/envs/dev`):

```sh
aws ssm start-session --target <instance id> --document-name AWS-StartPortForwardingSession --parameters "portNumber=8000,localPortNumber=8000" --profile osprey-dev --region us-east-1
```

Leave that window open and go to http://localhost:8000. Ctrl-C ends it. This is the only way to use real money.

## On a phone, or a browser without AWS tools

In the Session Manager window:

```sh
sudo bash /opt/osprey/src/deploy/devbox/tunnel.sh        # prints an https://...trycloudflare.com address
sudo bash /opt/osprey/src/deploy/devbox/tunnel.sh stop   # the address stops working
```

It is a free Cloudflare quick tunnel (no account). **Never use it for your own real money**: use the port forward
above. The API refuses the owner's real money (crypto and stocks) for any request that came through Cloudflare, or
from an address other than localhost (403 `real_money_local_only`). Invited customers' real money (their own Alpaca
accounts, [below](#real-money-for-invited-customers)) is the one thing that works through it, with their own login. Open the address on the phone and log in.
Login works only after the address is added in the Privy dashboard (allowed domains), and the address changes every
time the tunnel starts, including after the box restarts (it starts again by itself until you stop it). Anyone
with the address can open the login screen, so stop it when you are done. Expo Go can use it too: start Expo with
`EXPO_PUBLIC_API_URL=<the address>`.

## A fixed web address (your own domain)

The quick tunnel's address changes at every start, so Privy and Alpaca need it re-entered each time. A **named
tunnel** on your own domain is the same Cloudflare tool with an address that never changes (for example
`https://app.<your domain>`): for the phone, any browser, Privy login and Alpaca's sign-in, and the address Alpaca
needs for its review of live accounts. The domain costs about 10 USD a year (owner, 2026-12-22); the tunnel is free.
As with the quick tunnel, no inbound port opens on the box, and the owner's own real money still works only through
the port forward (403 `real_money_local_only`).

Once, at dash.cloudflare.com:

1. **Domain Registration, Register Domains:** buy a domain.
2. **Zero Trust, Networks, Tunnels, Create a tunnel:** choose **Cloudflared**, name it `osprey`. The next page shows
   an install command with a long token (starts with `eyJ`). Copy only the token; skip Cloudflare's install steps.
   The token is a secret: only on the box, never in chat or a file in the repo.
3. **Public hostname:** subdomain `app`, your domain, type **HTTP**, URL `api:8000`. Save.

Then one paste in the Session Manager window. It asks for the address and the token (hidden), stops the quick
tunnel, and updates the box, which starts the named tunnel and points Alpaca's sign-in at the new address:

```sh
sudo bash -c 'f=/opt/osprey/.env; read -r -p "Your address, e.g. https://app.example.com: " u; u=${u%/}; case "$u" in https://?*) ;; *) echo "It must start with https://. Nothing saved."; exit 1;; esac; read -r -s -p "Cloudflare tunnel token (hidden): " t; echo; [ -n "$t" ] || { echo "No token. Nothing saved."; exit 1; }; for kv in "PUBLIC_URL=$u" "CLOUDFLARE_TUNNEL_TOKEN=$t"; do sed -i "/^${kv%%=*}=/d" $f; printf "%s\n" "$kv" >> $f; done; echo Saved.; bash /opt/osprey/src/deploy/devbox/tunnel.sh stop >/dev/null 2>&1 || true' && curl -fsSL https://raw.githubusercontent.com/unconstructed/osprey-platform/refs/heads/main/deploy/devbox/install.sh | sudo bash
```

Then add the address in two dashboards:
- **Privy**, allowed domains: `https://app.<your domain>`. Remove any `trycloudflare.com` entries.
- **Alpaca**, Alpaca Connect, My Developed Apps, your app: redirect URI `https://app.<your domain>/api/brokers/alpaca/callback`,
  and the same address as the app's website.

Anyone with the address can open the app and log in, as with the quick tunnel.

## Sign-in buttons: Google, Apple and Microsoft

Email always works. Each other button shows on the first screen as soon as it is switched on in the Privy dashboard
(the app, **Login methods**, **Socials**); nothing changes on the box. All three use the redirect address
`https://auth.privy.io/api/v1/oauth/callback`.

- **Google:** already on (2026-12-24). It works with Privy's own Google credentials (Google's page then names Privy).
  Before launch, make an OAuth client of type Web application at console.cloud.google.com and enter its ID and secret.
- **Apple:** use your own credentials from the first day (Team ID, Service ID, Key ID, signing key): Privy can't
  move people from its Apple credentials to yours later. They need a paid Apple Developer account.
- **Microsoft:** Privy has none built in, so it is a custom provider, and its settings can't be edited once saved.
  1. entra.microsoft.com, **App registrations**, **New registration**: **Personal accounts only**;
     platform Web; the redirect address above. Then make a client secret with the longest expiry and copy its
     **Value**, not its Secret ID. Note when it expires: Privy says a saved provider's fields can't be changed, so ask
     Privy how to replace the secret well before then.
     Not work or school accounts: their admins can set any email on them, and Privy joins logins with the same email
     into one account, so someone could get into a customer's account.
  2. Privy, **Add custom provider**: display name `Microsoft`; the client ID and secret; authorization URL
     `https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize`; token URL
     `https://login.microsoftonline.com/consumers/oauth2/v2.0/token`; scopes `openid`, `profile`, `email`; PKCE on;
     user info source **ID Token**; field mapping
     `{"path_to_name": "name", "path_to_username": "preferred_username", "path_to_email": "email"}`.

Privy's setting to join logins with the same email into one account is on (checked 2026-12-24): someone who used email
before, then picks Google with the same address, should land in the same account. Try it once with your own address.

## Stocks: put Osprey's Alpaca paper key on the box

Stock prices, market hours and the list of stocks come with the free key of an Alpaca **paper** account. No order goes to
that account. Until the key is on the box, the app says stocks aren't switched on. The key never goes in the code, in chat or in a
log: only in `/opt/osprey/.env` (git-ignored, readable by root only).

1. Sign up or log in at alpaca.markets (free). At the top left, make sure you are in **Paper Trading** (not Live).
2. On the paper dashboard's home page, under **API Keys**, choose **Generate New Keys** (or **Regenerate**). Alpaca
   shows the **Key** and the **Secret**. The secret is shown **once**: keep this page open until step 3.
3. In the Session Manager window, run the install command (above). While there is no key on the box, it asks for
   the **Key** (starts with PK) and then the **Secret** (hidden as you paste; right-click pastes), saves them in
   `/opt/osprey/.env` and carries on. Press Enter at the first question to skip. It only asks once; it accepts paper
   keys only.
4. When it finishes, open the app: Stocks, Trade.

To change the key later: `sudo nano /opt/osprey/.env`, delete the two `ALPACA_API_` lines (Ctrl-O, Enter, Ctrl-X),
and run the install again. Or edit them in place and restart the API: `cd /opt/osprey/src && sudo docker compose up
-d api`. The code always uses Alpaca's paper trading address.

Check it worked: `sudo docker compose logs --tail 30 api` shows no "alpaca ... 401" lines, and Trade shows stock prices.
Lost the secret? Regenerate the keys in Alpaca and replace both lines.

## Stocks: let customers connect their own Alpaca paper account

Paper stocks run in each customer's own Alpaca paper account, never in Osprey's. In the app, on paper money (Account
switches to it): Account, Stock broker, Connect: sign in on Alpaca's own page and pick a paper account. It also works before Alpaca
approves the app for real accounts. The real-money connection uses the same app and settings
([below](#real-money-for-invited-customers)). Their access token is kept encrypted on the box (with `BROKER_TOKEN_KEY`, which the install makes
by itself) and never reaches the app.

1. In Alpaca's dashboard, open **OAuth Apps** (under your profile or the Connect / developer section) and create an
   app. Paper-only use needs no approval from Alpaca.
2. As its **redirect URI**, enter exactly `http://localhost:8000/api/brokers/alpaca/callback`. That address works on
   your computer while the port forward is open (`Open the app on your computer`, above). Alpaca shows a **Client
   ID** and a **Client Secret** (keep the secret page open until step 3).
3. `sudo nano /opt/osprey/.env`, add, then save and leave as before:

   ```
   ALPACA_CLIENT_ID=...
   ALPACA_CLIENT_SECRET=...
   ```

4. Run the install command again (it adds `BROKER_TOKEN_KEY` if missing), or `sudo docker compose up -d api`.

**Other brokers, through SnapTrade:** the install asks once for the SnapTrade Client ID and Consumer key
(dashboard.snaptrade.com, API keys). Only the owner (`REAL_MONEY_PRIVY_DID`) then sees Your own broker in Account, Stock
broker. "Trade stocks here" on an account sends real-money stock orders there, within `REAL_MONEY_MAX_*`; customers can only at
brokers in `brokerlinks.TRIED`, once a real order with part shares went through. To open it to every customer, add `SNAPTRADE_FOR=all` to `.env` and run the install again.

**On a phone (Cloudflare tunnel):** Alpaca sends the customer back to the registered address, and the tunnel's
address changes at each start. To connect from a phone, add `https://<tunnel address>/api/brokers/alpaca/callback`
as a second redirect URI in Alpaca, put the same address in `.env` as `ALPACA_REDIRECT_URI=...`, and restart the API.
A fixed public address (a domain, or a named Cloudflare tunnel) removes this step; it is not set up.

*Not checked from here:* whether Alpaca accepts an `http://localhost` redirect URI. If it refuses one, use the
tunnel's https address as above.

## Real money (owner only)

Only you, the owner, can trade **stocks with real money**, in your own live Alpaca account, with hard caps (owner,
2026-12-16). Nobody else sees it or can reach it. Real money for crypto has [its own section](#real-money-for-crypto-owner-only). It stays off until the settings below are
on the box. No App Store build is needed: the web app on the box is enough (the phone in Expo Go can't log in yet,
so use the web). **Never paste the keys into chat, a message or a file in the repo**: only into `/opt/osprey/.env`
on the box.

0. **Stocks must already be on**: Osprey's paper key (`ALPACA_API_KEY_ID` and `ALPACA_API_SECRET_KEY`, the Stocks
   section above). Real money uses it for prices and can't run without it (see the warning below).
1. **Make a Live API key.** Log in at alpaca.markets. At the top left, switch from Paper Trading to **Live** (your live
   account must be open and funded). On the live dashboard's home page, under **API Keys**, choose **Generate New
   Keys**. Alpaca shows the **Key** (a live key starts with AK, not PK) and the **Secret**, shown **once**: keep the
   page open until step 3. Never put it in the paper key's `ALPACA_API_` lines.
2. **Find your Privy DID.** In the Privy dashboard, open your app, then **Users**, find your own row (the email you
   log in with) and copy its ID. It starts with `did:privy:`.
3. **Put them on the box.** In the Session Manager window, `sudo nano /opt/osprey/.env`, add these lines at the end
   with your values, then save and leave (Ctrl-O, Enter, Ctrl-X):

   ```
   ALPACA_LIVE_KEY_ID=AK...
   ALPACA_LIVE_SECRET_KEY=...
   REAL_MONEY_PRIVY_DID=did:privy:...
   REAL_MONEY_MAX_TRADE_USD=100
   REAL_MONEY_MAX_TOTAL_USD=500
   ```

   The caps are the most one buy may spend and the most that may be in stocks (positions plus buys waiting to fill,
   also ones you place in Alpaca's own app). Left out, they are 100 and 500 USD. Write them as plain numbers such as
   100 or 500: no `$`, commas or words (see the warning below). These are the most anyone may use; in the app you
   (and each invited customer) can only set lower ones, under Real money, Lower your caps. Sells are never capped. A recurring buy over the cap a trade can't be saved with real money, and a stock mix or rule
   doesn't start with real money when its money would go past the total or its biggest buy past the cap a trade.
4. **Run the install command again** (above), so the API starts with them.
5. **Turn it on.** Open the web app at http://localhost:8000 (the port forward, above) and **log in** with your
   email. Account now shows **Real money (stocks)**, with the caps. Turn the switch on and type REAL MONEY. From then
   on every stock screen says **REAL MONEY** in red, and new stock orders, mixes, rules and recurring buys use real
   dollars. Turning it on first reads your live account: a wrong key says so and stays off.

Turn the switch **off** to stop trading stocks: your real-money mixes, rules and recurring buys stop and trades waiting
for your OK are skipped; nothing is sold (your shares stay in your Alpaca account).

**Warning: a settings mistake turns real money off.** If `.env` has a mistyped cap (not a plain number above 0), is
missing Osprey's paper key (step 0), or has lost the live key, its secret or the DID, the next install (any time the
API starts) turns the switch off and stops your real-money mixes, rules and recurring buys, as if you had turned it
off yourself (Activity says why; nothing is sold). Fixing `.env` doesn't bring them back: after fixing it and running
the install again, turn the switch on and type REAL MONEY again, then start what you want again.

If an order's answer from Alpaca is lost, the app says it couldn't tell whether Alpaca got it: check your orders in
Alpaca before trying again. Osprey matches it back within a few minutes, and it counts toward the cap meanwhile.

Check it worked: the card shows under Account only when you are logged in as yourself; if it doesn't, check the DID
(the whole `did:privy:...`), that all three of the key, secret and DID lines are there, that the caps are plain
numbers above 0, that stocks are on (Trade shows Stocks), and that the install ran again. The keys never show in the app, the logs or Activity. Alpaca charges no commission on US stocks; sells pay
small regulatory fees. *Not checked from here:* a real order with your live key (the tests use a stand-in account).

## Real money for invited customers

Your customers can trade **stocks with real money in their own live Alpaca account** (owner, 2026-12-20): every
customer who logs in, or only the ones you list.
Alpaca is their broker and holds their money; Osprey only places their orders, within the same caps as yours (they
can set lower ones). Crypto stays yours only. It stays off until all of this is done:

1. **Real money for stocks is set up** (the section above: the caps, and Osprey's paper key), and **customers can
   already connect their own paper account** (the Stocks section: the OAuth app's client ID and secret, and
   `BROKER_TOKEN_KEY`).
2. **Alpaca approves Osprey's OAuth app for live accounts.** In Alpaca's dashboard, open the OAuth app and ask for
   live access (Alpaca reviews it). Until then Alpaca's sign-in won't offer a live account.
3. **Turn it on for customers.** Add one line to `/opt/osprey/.env` (`sudo nano /opt/osprey/.env`), then run the
   install command again:

   ```
   REAL_MONEY_INVITED_DIDS=all
   ```

   `all` lets every customer who logs in connect their own account. To let in only some people instead, list their
   Privy IDs (Privy dashboard, **Users**, their row: `did:privy:...`), separated by commas. Either way you keep your
   own path above, never this one.
4. **They connect and turn it on.** Through the tunnel (or the web app), logged in: Account, **Stock broker**,
   **Connect real-money account**, sign in at Alpaca and pick their live account (a paper one is refused). Then
   Account, **Real money (stocks)**, switch on, type REAL MONEY (and Face ID or a fingerprint on a phone that has
   one). The tunnel address must be on Privy's allowed domains and Alpaca's redirect list, as for paper.

To turn it off for everyone, remove the line (or, with a list, remove someone's ID) and run the install again: their
switch turns off and their real-money mixes,
rules and recurring buys stop (nothing is sold; their shares stay in their Alpaca account). Disconnecting their
account in the app does the same. *Not checked from here:* a real customer's live sign-in (the tests use a stand-in).

## Real money for crypto (owner only)

Only the owner can trade **crypto with real money** (owner, 2026-12-16): BTC (as cbBTC) and ETH (as WETH), with USDC
as cash, on Base mainnet, from the owner's own Privy wallet. Every swap goes through 0x and is signed by Osprey's own
key, which Privy lets sign only what Osprey's Privy policy allows, within Osprey's caps. Hand trades, approvals,
Osprey mixes, Your own mix, rules, recurring buys and Auto-trade all work this way. Nobody else sees it or has
crypto. Web only, through the port forward. Day to day, and when something goes wrong:
the runbook, [docs/real-money-crypto.md](../../docs/real-money-crypto.md). **Never paste a key or secret into chat, a
message or a file in the repo**: the install asks for each one on the screen and keeps it only in `/opt/osprey/.env`.

First read the runbook's "Decided for the owner overnight" and "What it costs" (free plans only; two prices to
check). Then, in this order:

1. **The owner's Privy DID.** Already there if real-money stocks are set up. If not: Privy dashboard, the app,
   **Users**, the owner's own row, copy its ID (`did:privy:...`); then in the Session Manager window
   `sudo nano /opt/osprey/.env`, add `REAL_MONEY_PRIVY_DID=did:privy:...` at the end, save and leave (Ctrl-O, Enter,
   Ctrl-X). Crypto doesn't need the live Alpaca key.
2. **Privy dashboard** (the same app as the login):
   1. Check that wallets run in TEE mode (wallet settings). If not, migrate: it is one-way.
   2. Turn on signers (server-side access to wallets; under User management, Authentication, Advanced).
   3. **Authorization keys** (Wallet infrastructure): create a key named `osprey-signer`. Note its **ID** (public).
      Privy shows its **private key once** (it starts with `wallet-auth:`): keep that page open until step 5.
   4. Create a second key, `osprey-policy-owner`. Note its **ID**. Keep its private key offline in a password
      manager, or throw it away: it never goes on the box, so nothing on the box can change Osprey's policy.
   5. App settings: copy the **App Secret** for step 5.
   6. Allowed domains: `http://localhost:8000` must be listed (it is, if login works). Remove every tunnel address
      (`https://...trycloudflare.com`) or `*.trycloudflare.com` entry added earlier, and stop the tunnel
      (`tunnel.sh stop`), before you put money in the wallet. The API refuses real money through the tunnel anyway
      (403 real_money_local_only); this keeps your login off it too.
   7. Check privy.io/pricing: signers and policies must be on the free plan. If they cost money, stop: the owner
      decides.
3. **0x.** Check 0x.org/pricing for a fee on swaps (the free plan may add one on some pairs). Then sign up at
   dashboard.0x.org (free plan, no card), create an app and copy its **API key**.
4. **Base mainnet RPC.** Coinbase Developer Platform (portal.cdp.coinbase.com), **Node**, free tier (no card), Base
   mainnet: copy the endpoint URL. It holds a key, so treat it as a secret. (Alchemy's free plan works too.)
5. **Run the install command again** ([above](#install-or-update)). With the DID set, it asks for the App Secret,
   the `osprey-signer` private key and its ID, the `osprey-policy-owner` ID, the 0x key and the RPC URL. The secrets
   stay hidden while pasted (right-click pastes); the two IDs show. Enter skips one (crypto stays off). It also sets
   the caps (100 USD a swap, 500 in coins, 1,000 traded a day) and starts in a **dry run**
   (`REAL_MONEY_CRYPTO_DRY_RUN=1`: nothing is signed). Change a cap later only as the runbook says (a new policy).
6. **Make Osprey's Privy policy:** `sudo bash /opt/osprey/src/deploy/devbox/privy-policy.sh`. It shows the limits,
   asks for MAKE, makes the policy (owned by `osprey-policy-owner`), saves `PRIVY_POLICY_ID` and restarts the API.
7. **Check:** `cd /opt/osprey/src && sudo docker compose exec api python -m osprey_api.realcrypto.check`. Every line
   must say OK, except two SKIPs until crypto is on (Osprey's key isn't on the wallet yet). Then
   `sudo docker compose exec api python -m osprey_api.realcrypto.liquidity`: it checks all 35 Base coins and prints
   any 0x fee; BTC and ETH must pass. Its last line is the `REAL_MONEY_CRYPTO_COINS=` setting of the coins that passed:
   to trade more than BTC and ETH, copy it into `.env` and redo step 6 (the runbook, "Choosing the coins").
8. **Fund the wallet on Base mainnet.** Its address is the owner's Privy wallet's (the same as the test wallet's);
   after step 9 the app shows it under Account, Your wallet on Base. Start with about **20 USD of USDC** and **5 USD
   of ETH** (for network fees). From Coinbase, withdraw on the **Base** network, never Ethereum. Later keep the wallet
   near the caps, not more (the runbook says why).
9. **Turn it on, in the dry run.** Open http://localhost:8000 (the port forward), log in, switch the top to **Real**,
   then Account, **Real money (crypto)**: turn it on and type REAL MONEY. Privy's window asks to allow Osprey's key on
   the wallet: allow it. If anything isn't ready, the card says what and stays off. Run the check (step 7) again: now
   every line must say OK, the last one being Privy refusing a call Osprey never makes.
10. **Dry run for about a day, then go live** with a first 5 USD swap: the runbook's steps.

Turn it **off** in the app (Account, Real money (crypto)): queued swaps are cancelled, a swap already sent is still
followed and booked, nothing is sold, and Osprey's key comes off the wallet. Other ways to stop it (on the box, or in
Privy's dashboard): the runbook, "Turning it off".

**Warning: a settings mistake turns it off.** A missing key, a mistyped cap or a policy that doesn't match the caps
turns crypto off at the next start or hourly check (the inbox says why; nothing is sold). After fixing it, turn it on
and type REAL MONEY again.

## Keep the box running

Automatic trading needs the box on. While it is stopped, nothing automatic happens with real money: Auto-trade,
approvals, rules (stop-losses too), recurring buys, the wallet check and the health check all wait, and nothing is
sold; the coins stay in the wallet. A swap already sent still finishes on Base and is booked when the box is back.
Trades that waited too long are skipped and caught up where the strategy allows. So if Auto-trade or stop-losses
should work while the owner is away, keep it on (about 19 USD a month instead of 5). The owner keeps it on once
real-money crypto is live (owner, 2026-12-16).

## Backups

The install sets a copy of the whole database every night at 03:17 UTC (`deploy/devbox/backup.sh`, from
`/etc/cron.d/osprey-backup`): `/opt/osprey/backups/osprey-<time>.dump`, readable by root only, the newest 14 kept.
Strategies, rules and Activity live only in that database (the coins are on Base). The `.env` is never copied: if the
box is lost, make new keys in Privy, 0x and the RPC provider.

```sh
sudo tail -3 /var/log/osprey-backup.log                          # last night's copy: "backup: ok ..."
sudo bash /opt/osprey/src/deploy/devbox/backup.sh                # a copy now
sudo bash /opt/osprey/src/deploy/devbox/backup.sh test           # prove a copy restores (a scratch database; once)
```

Restoring over the real database: the runbook, "Backups and restore". **A copy to S3 too** (off by default; a few
cents a month, the owner's call): in the AWS console make an S3 bucket in us-east-1 (Block all public access on, the
default), give it a lifecycle rule that deletes copies after 30 days, and give the box's role `osprey-dev-box` an
inline policy allowing `s3:PutObject` on `arn:aws:s3:::<bucket>/osprey-dev/*`. Then add `BACKUP_S3_BUCKET=<bucket>`
to `/opt/osprey/.env` and run `backup.sh` once: it says "copied to s3://...". *Not checked from here:* the copy to S3
(it uses the AWS CLI's Docker image with the box's role).

## Everyday commands

In the Session Manager window, always from `/opt/osprey/src` (not `/opt/osprey`):

```sh
cd /opt/osprey/src
sudo docker compose ps                                 # what runs, and whether it is healthy
sudo docker compose logs -f api                        # the API's log; Ctrl-C to leave
sudo docker compose logs --tail 50 engine-steady-mix   # an engine's latest lines
sudo docker compose restart api                        # restart one part
sudo docker compose --profile tunnel stop              # stop the app and the tunnel (the box still runs and costs money)
sudo docker compose up -d                              # start it again
sudo docker compose exec postgres psql -U osprey       # database shell
sudo docker compose exec api python -m osprey_api.realcrypto.check   # real money for crypto: every line OK?
```

An engine is "healthy" when it has reported to the API in the last 11 minutes (Your own mix's and engine-stocks,
which have no model account to report: when the API has answered them in the last 2 minutes). engine-stocks
logs each Test it first it runs (`sudo docker compose logs --tail 50 engine-stocks`). Settings are in `/opt/osprey/.env`
(`sudo nano /opt/osprey/.env`, then `sudo docker compose up -d`). To make a new token, delete its line and run the
install again.

## Delete all data

This deletes every account, trade and setting on the box. **With real money set up, don't**: it also deletes the
owner's real-money books, strategies, rules and Activity (the coins stay on Base, but Osprey loses track of them). If
it must be done, turn real money off first and make a copy (`sudo bash /opt/osprey/src/deploy/devbox/backup.sh`).

```sh
cd /opt/osprey/src
sudo docker compose exec postgres psql -U osprey -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'
sudo docker compose restart api
```

The API makes empty tables when it starts, and the engines report their model accounts again within 5 minutes.
While an engine is stopped, subscriptions on their own settings for its strategy (and Your own mix, for its
engine) do not trade; they carry on when it is back. Without engine-stocks, stock mixes are not decided and Test it
first waits (a test not run in 10 minutes fails with "The test didn't finish. Try again.").

## What runs, and how much memory it uses

| Part | Memory limit | Measured |
|---|---|---|
| Postgres (the box's data volume, kept) | 384 MB | about 60 MB |
| API with the web app | 384 MB | about 90 MB |
| Each of the six crypto engines | 320 MB | 95 to 115 MB (up to about 150 MB) |
| engine-stocks (the stock mixes, Test it first) | 384 MB | about 105 MB idle; about 285 MB while a 30-holding test runs, about 245 MB after (measured locally) |
| Valkey (the box's own, left as it was; nothing uses it yet) | none | about 10 MB |
| Cloudflare tunnel, when on | 128 MB | |

About 0.9 GB of the box's 2 GB in use (the parts added up, up to about 1.4 GB in longer runs and after a big Test it
first; not yet measured with all seven engines running). A build peaks at about 0.7 GB (the web app's build, with Node's memory
capped), so it fits next to the running app, with the 2 GB of swap as a cushion. Each part keeps at most 30 MB of
logs. Old images are removed after each update.
