# Going to prod

Prod is a **separate AWS account** on Base mainnet with real money. Dev runs everything on one server to save
money; prod uses AWS-managed services that keep a standby copy, take backups and patch themselves.

## Start it with one prompt

Paste this into Claude Code:

> Set up prod by following infra/PROD.md. Show me each plan in plain English with its monthly cost, and wait for
> my yes before every apply.

## What gets built

| Piece | Module | Prod setting | Tested in dev? |
|---|---|---|---|
| State bucket | `bootstrap` | `aws_profile = "osprey-prod"` | Yes |
| Network | `network` | own range, e.g. `10.20.0.0/16`, **plus NAT gateway** (see README) | Yes, without NAT |
| Postgres | `database` | `multi_az = true`, `deletion_protection = true`, `backup_retention_days = 7` or more | Yes, single-AZ |
| Redis (Valkey) | `redis` | `node_count = 2`, `snapshot_days = 7` | Yes, one node |
| Trade queue + DLQ | `queues` | as dev | Yes |
| KMS key + secret slots | `secrets` | as dev; fill in the prod values in the console | Yes |
| App servers, load balancer + WAF, domain + HTTPS, deploy, monitoring, CloudTrail + Object Lock audit archive | not written yet | see `docs/app/technical.md`, Hosting | **No** |

The last row has never run anywhere. Build it and test it with testnet money before any real money.

## Steps

1. **Account:** new AWS account on a **paid plan** (the free plan allows only 1 day of database backups). Root
   MFA, a budget alarm, an admin user with MFA, CLI profile `osprey-prod`.
2. **State bucket:** run `infra/bootstrap` with the `osprey-prod` profile.
3. **Environment:** copy `infra/envs/dev` to `infra/envs/prod`. Change the backend `bucket`, `key` and `profile`,
   the provider `profile`, the `Env` tag and the network range. Replace the `devbox` module with `database` and
   `redis` using the prod settings above. Add the NAT gateway.
4. **App hosting:** write the modules in the last table row, then plan, review and apply them.
5. **Before real money for customers:** an independent security review of the trade router and the auto-trading
   permission (`technical.md`, Security baseline), restore a backup to prove it works, and the owner's explicit go for
   mainnet. Also before any customer: a lawyer (money transmission, whether a server key that signs is "control",
   adviser rules), a production Privy app, and the signing key in KMS or Secrets Manager
   (`docs/real-money-crypto.md`, Before any customer).

## The owner's own real money, before prod

Decided for the owner on 2026-12-16 (the owner asked for everything to be approved overnight; the owner can change any
of it): the owner's own real money runs on the **dev box** until this prod account exists, and nobody else's does.

- **Where:** the dev box (`deploy/devbox/README.md`), reached only through the **Session Manager port forward**
  (`http://localhost:8000`), never the public Cloudflare tunnel. The API port is bound to the box itself, and the box
  takes no inbound connections. The API enforces it too: real money (crypto, and changes to real stocks) is refused
  with 403 `real_money_local_only` for a request that came through Cloudflare (its `Cf-*` headers) or for a host
  other than localhost. Real money is web only; the app is not published. Customers' own crypto is built to work from
  the public address, and stays off here: `REAL_MONEY_CRYPTO_INVITED_DIDS` is unset until this prod account exists.
- **What:** the owner's own live Alpaca stock account (capped, `REAL_MONEY_MAX_*`) and real-money crypto on Base
  mainnet from the owner's own Privy wallet, signed by Osprey's key within Osprey's caps and a Privy policy
  (`REAL_MONEY_CRYPTO_*`; the runbook: `docs/real-money-crypto.md`).
- **Its keys:** in the root-only `/opt/osprey/.env` on the box, not in Secrets Manager (no extra cost; the owner's call).
  They move to KMS or Secrets Manager here before any customer.
- **The independent security review:** deliberately deferred, not done. Go live after the dry run with at most about
  100 USD in the wallet, and keep it near the caps, not more, until the owner decides on the review (its price is
  unknown; the owner gets a quote).
- **Backups:** a nightly copy on the box (`deploy/devbox/backup.sh`, from the install's cron); a copy to S3 only when
  the owner sets `BACKUP_S3_BUCKET` (a few cents a month). The restore is proven with `backup.sh test`, run once by the
  owner after the first nightly copy (`docs/real-money-crypto.md`, Backups and restore). Not done yet.
- **Running time:** keeping the box on 24/7 (about 19 USD a month) is the owner's call. While it is off, nothing
  automatic runs: no Auto-trade, rules (stop-losses included), recurring buys or checks; nothing is sold.
