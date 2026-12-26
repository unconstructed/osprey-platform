# Infrastructure (Terraform, AWS us-east-1)

- `bootstrap/` - the S3 bucket that holds Terraform state for every other root. Run once; its own state is local.
- `envs/dev/` - dev: the network, one small server (the "dev box") running the whole stack, the trade queue and
  the secret slots.
- `modules/` - building blocks. `database` (RDS) and `redis` (ElastiCache Valkey) are the AWS-managed versions for
  prod; both were built and tested once in dev before dev moved to the dev box.
- `PROD.md` - how to stand up prod (a separate AWS account).

Run from a root folder with the `osprey-dev` profile set up:

    terraform init
    terraform plan
    terraform apply   # only after the owner has seen the plan and said yes

Environments use the bucket like this (S3-native locking, no DynamoDB):

    backend "s3" {
      bucket       = "<state_bucket output>"
      key          = "dev/terraform.tfstate"
      region       = "us-east-1"
      encrypt      = true
      use_lockfile = true
    }

## Dev box

One `t4g.small` server (2 vCPU, 2 GB memory plus 2 GB swap, Ubuntu 24.04, ARM) in a public subnet with a fixed
address and **no inbound ports**. Docker Compose in `/opt/osprey` runs Postgres 17 and Valkey 8 (Redis-compatible).
The app runs next to them from `/opt/osprey/src`: the API serving the web app and seven engines (pretend money).
Ubuntu installs security updates automatically.

- **Get in:** AWS console, EC2, Instances, `osprey-dev`, Connect, Session Manager. No SSH keys.
- **The app:** install or update it with one command, then open it on your computer at `http://localhost:8000`
  through a Session Manager port forward, or on a phone through a Cloudflare tunnel: `deploy/devbox/README.md`.
- **Database shell:** `sudo docker compose -f /opt/osprey/compose.yaml exec postgres psql -U osprey`
- **Passwords:** generated on the box into `/opt/osprey/.env` (root only): the database password on first boot, the
  app's tokens by its install. They never leave the box and are not in code or Terraform state.
- **Off switch:** EC2, Instances, Stop. Stopped, it costs about $5 a month (disk and fixed address). Data survives
  a stop and start, but not a rebuild.
- **Rebuild** (wipes dev data and re-runs `modules/devbox/cloud-init.sh`; then install the app again):
  `terraform apply -replace=module.devbox.aws_instance.this`
- Dev data is pretend, so there are no backups.

Monthly cost, running: server ~$12.30, disk ~$1.60, fixed address ~$3.65, KMS key and two secrets ~$1.80;
queue, network and state bucket ~$0. About **$19**.

## Network and the NAT gateway

Dev has **no NAT gateway**, to save about $33 a month per zone (plus $0.045 per GB of traffic through it).
Private subnets have no route to the internet; a free S3 gateway endpoint lets them reach S3.

What that means in dev:
- The dev box sits in a public subnet with a public address, so it can download updates and call Privy, the RPC
  provider and CoW Protocol. It accepts no inbound connections.
- The private subnets are empty in dev.

**A NAT gateway (or VPC interface endpoints) becomes required when** any service must reach the internet from a
private subnet. That happens in **prod**: the trade router, chain watcher and workers belong in private subnets
but must call Privy, the RPC provider, CoW Protocol and the ramps. Budget one NAT gateway per zone in prod (about $66 a month
for two zones), or one shared NAT gateway (about $33) if a single-zone outage is acceptable for outbound calls.
Interface endpoints for ECR, Logs and Secrets Manager cost about $7 a month each per zone, so in our case they
are not cheaper than a NAT gateway.
