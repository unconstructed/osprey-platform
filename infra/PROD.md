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
5. **Before real money:** an independent security review of the trade router and the auto-trading permission
   (`technical.md`, Security baseline), restore a backup to prove it works, and the owner's explicit go for mainnet.
