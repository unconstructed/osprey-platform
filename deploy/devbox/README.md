# Osprey on the AWS dev box

The whole testnet alpha (pretend money only, except the owner's own real-money stocks: [Real money (owner
only)](#real-money-owner-only)) runs on the dev box (`infra/README.md`, Dev box) in Docker: Postgres,
the API serving the web app, and seven engines: one per crypto strategy, one for Your own mix, and engine-stocks for
the stock mixes. The box accepts no connections from
the internet; you reach it through AWS Session Manager.

**Cost:** running, about 19 USD a month; stopped, about 5 (`infra/README.md`). Stop it when you are not using it:
EC2, Instances, `osprey-dev`, Instance state, Stop. When you start it again, the app starts by itself.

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

Leave that window open and go to http://localhost:8000. Ctrl-C ends it.

## On a phone, or a browser without AWS tools

In the Session Manager window:

```sh
sudo bash /opt/osprey/src/deploy/devbox/tunnel.sh        # prints an https://...trycloudflare.com address
sudo bash /opt/osprey/src/deploy/devbox/tunnel.sh stop   # the address stops working
```

It is a free Cloudflare quick tunnel (no account). Open the address on the phone: Demo works straight away. Live
login works only after the address is added in the Privy dashboard (allowed domains), and the address changes every
time the tunnel starts, including after the box restarts (it starts again by itself until you stop it). Anyone
with the address can use the app and make as many pretend accounts as they like (pretend money, dev tools on), so
stop it when you are done. Expo Go can use it too: start Expo with
`EXPO_PUBLIC_API_URL=<the address>`.

## Stocks: put Osprey's Alpaca paper key on the box

Stocks in Demo run on an Alpaca **paper** account (Alpaca's pretend money, real prices) and need Osprey's own paper
key. Until it is on the box, the app says stocks aren't switched on. The key never goes in the code, in chat or in a
log: only in `/opt/osprey/.env` (git-ignored, readable by root only).

1. Sign up or log in at alpaca.markets (free). At the top left, make sure you are in **Paper Trading** (not Live).
2. On the paper dashboard's home page, under **API Keys**, choose **Generate New Keys** (or **Regenerate**). Alpaca
   shows the **Key** and the **Secret**. The secret is shown **once**: keep this page open until step 3.
3. In the Session Manager window, run the install command (above). While there is no key on the box, it asks for
   the **Key** (starts with PK) and then the **Secret** (hidden as you paste; right-click pastes), saves them in
   `/opt/osprey/.env` and carries on. Press Enter at the first question to skip. It only asks once; it accepts paper
   keys only.
4. When it finishes, open the app: Trade, Stocks.

To change the key later: `sudo nano /opt/osprey/.env`, delete the two `ALPACA_API_` lines (Ctrl-O, Enter, Ctrl-X),
and run the install again. Or edit them in place and restart the API: `cd /opt/osprey/src && sudo docker compose up
-d api`. The code always uses Alpaca's paper trading address.

Check it worked: `sudo docker compose logs --tail 30 api` shows no "alpaca ... 401" lines, and Account, Stock broker
shows the paper account's cash (100,000 USD at first, unless you changed it in Alpaca). To reset the stock side, use
**Reset account** in Alpaca's paper dashboard; Osprey's Reset Demo only resets crypto. Lost the secret? Regenerate
the keys in Alpaca and replace both lines. Every Demo user shares this one paper account until each customer can
connect their own.

## Stocks: let customers connect their own Alpaca paper account

Without this, everyone's Demo stocks use Osprey's paper account (above). With it, Account, Stock broker shows
**Connect with Alpaca**: the customer signs in on Alpaca's own page, picks a paper account, and their stock orders
go there instead. Their access token is kept encrypted on the box (with `BROKER_TOKEN_KEY`, which the install makes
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

**On a phone (Cloudflare tunnel):** Alpaca sends the customer back to the registered address, and the tunnel's
address changes at each start. To connect from a phone, add `https://<tunnel address>/api/brokers/alpaca/callback`
as a second redirect URI in Alpaca, put the same address in `.env` as `ALPACA_REDIRECT_URI=...`, and restart the API.
A fixed public address (a domain, or a named Cloudflare tunnel) removes this step; it is not set up.

*Not checked from here:* whether Alpaca accepts an `http://localhost` redirect URI. If it refuses one, use the
tunnel's https address as above.

## Real money (owner only)

Only you, the owner, can trade **stocks with real money**, in your own live Alpaca account, with hard caps (owner,
2026-12-16). Nobody else sees it or can reach it; crypto stays test money. It stays off until the settings below are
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
   100 or 500: no `$`, commas or words (see the warning below). Change them only here: the app can't. Sells are
   never capped. A recurring buy over the cap a trade can't be saved with real money, and a stock mix or rule
   doesn't start with real money when its money would go past the total or its biggest buy past the cap a trade.
4. **Run the install command again** (above), so the API starts with them.
5. **Turn it on.** Open the web app at http://localhost:8000 (the port forward, above) and **log in** with your
   email. Account now shows **Real money (stocks)**, with the caps. Turn the switch on and type REAL MONEY. From then
   on every stock screen says **REAL MONEY** in red, and new stock orders, mixes, rules and recurring buys use real
   dollars. Turning it on first reads your live account: a wrong key says so and stays off.

Turn the switch **off** to go back to paper: your real-money mixes, rules and recurring buys stop and trades waiting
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
```

An engine is "healthy" when it has reported to the API in the last 11 minutes (Your own mix's and engine-stocks,
which have no model account to report: when the API has answered them in the last 2 minutes). engine-stocks
logs each Test it first it runs (`sudo docker compose logs --tail 50 engine-stocks`). Settings are in `/opt/osprey/.env`
(`sudo nano /opt/osprey/.env`, then `sudo docker compose up -d`). To make a new token, delete its line and run the
install again.

## Reset the Demo data

This deletes every pretend account, trade and setting on the box. There is no backup (the data is pretend).

```sh
cd /opt/osprey/src
sudo docker compose exec postgres psql -U osprey -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'
sudo docker compose restart api
```

The API makes empty tables when it starts, and the engines report their model accounts again within 5 minutes.
While an engine is stopped, subscriptions on their own settings for its strategy (and Your own mix, for its
engine) do not trade; they carry on when it is back. Without engine-stocks, stock mixes are not decided and Test it
first waits (a test not run in 10 minutes fails with "The test didn't finish. Try again.").
A browser keeps its device ID, so it gets a fresh 10,000 pretend USD.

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
