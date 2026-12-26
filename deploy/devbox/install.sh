#!/bin/bash
# Installs or updates the Osprey testnet alpha (test money, except the owner's real money when set up) on the
# AWS dev box: the API serving the web app and the seven engines, next to the box's own Postgres (its data is kept)
# and Valkey. Run as root through Session Manager. Safe to run again: it updates the code, rebuilds and restarts what
# changed, and keeps data and tokens.
#
#   curl -fsSL https://raw.githubusercontent.com/unconstructed/osprey-platform/refs/heads/main/deploy/devbox/install.sh | sudo bash
#
# Optional: a branch as the first argument (... | sudo bash -s -- <branch>). OSPREY_DIR (default /opt/osprey) and
# OSPREY_REPO change where it installs and what it clones, for testing elsewhere.
set -euo pipefail

say() { printf '\n== %s\n' "$*"; }
die() { printf '\nStopped: %s\n' "$*" >&2; exit 1; }

main() {
  local branch="${1:-main}"
  local base="${OSPREY_DIR:-/opt/osprey}"
  local repo="${OSPREY_REPO:-https://github.com/unconstructed/osprey-platform.git}"
  local src="$base/src"
  ENV_FILE="$base/.env"
  src_dir="$src"

  [ "$(id -u)" = 0 ] || die "run this as root (sudo bash)."
  [ -f "$ENV_FILE" ] || die "$ENV_FILE is missing. The box makes it on first start (infra/modules/devbox/cloud-init.sh)."
  docker compose version >/dev/null 2>&1 || die "Docker Compose is missing. The box installs it on first start."

  # git, and buildx (Docker's builder; Ubuntu's Docker leaves it out), if missing.
  local missing=()
  command -v git >/dev/null || missing+=(git)
  command -v cron >/dev/null || missing+=(cron) # runs the nightly backup
  docker buildx version >/dev/null 2>&1 || missing+=(docker-buildx)
  if [ ${#missing[@]} -gt 0 ]; then
    say "Installing ${missing[*]}"
    apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${missing[@]}" >/dev/null
  fi

  say "Getting the code (branch $branch)"
  if [ -d "$src/.git" ]; then
    git -C "$src" fetch -q --depth 1 origin "$branch"
    git -C "$src" checkout -q -f -B "$branch" FETCH_HEAD
  else
    git clone -q --depth 1 --branch "$branch" "$repo" "$src"
  fi
  git -C "$src" log -1 --format='Now at %h: %s'
  ln -sfn ../.env "$src/.env" # compose.yaml reads its settings from .env next to it

  say "Settings ($ENV_FILE, readable by root only)"
  # Secrets: made once, never printed. Delete a line and run this again to make a new one.
  add_secret_if_missing ENGINE_TOKEN
  add_secret_if_missing ADMIN_TOKEN
  add_secret_if_missing BROKER_TOKEN_KEY # encrypts customers' broker tokens
  # Public settings. The dev tools are on (this is a test box); pretend money stays off (PRETEND_MONEY).
  local app_id
  app_id=$(sed -n "s/^export const PRIVY_APP_ID = '\([^']*\)';.*/\1/p" "$src/apps/mobile/src/config.ts")
  [ -n "$app_id" ] || echo "Note: no Privy App ID found in apps/mobile/src/config.ts, so Live login will not work."
  set_value PRIVY_APP_ID "$app_id"
  add_if_missing ALLOWED_ORIGINS http://localhost:8000
  add_if_missing DEV_TOOLS 1
  # The same Compose project as the box's own compose.yaml, so Postgres keeps its data volume. Valkey is not in
  # compose.yaml (nothing uses it yet): leave it running and don't suggest removing it.
  set_value COMPOSE_PROJECT_NAME "$(basename "$base")"
  set_value COMPOSE_IGNORE_ORPHANS true
  echo "Tokens are set; Privy App ID, web address and dev tools are set."
  ask_alpaca_key_if_missing
  ask_real_crypto_if_missing
  ask_snaptrade_if_missing
  use_public_url
  add_backup_cron

  cd "$src"
  say "Building (the first time takes about 10 minutes on the box; later about 1 to 5)"
  docker compose build

  say "Starting Postgres, the API and the engines"
  docker compose up -d
  if named_tunnel_set; then docker compose --profile named-tunnel up -d named-tunnel; fi
  docker image prune -f >/dev/null                    # old images from earlier updates
  docker builder prune -f --filter until=168h >/dev/null # build steps not used for a week

  say "Waiting for the API"
  local addr
  addr=$(docker compose port api 8000)
  for _ in $(seq 1 60); do
    if curl -fsS --noproxy '*' --max-time 5 "http://$addr/api/health" >/dev/null 2>&1; then
      docker compose ps --format 'table {{.Service}}\t{{.Status}}'
      # The live vs backtest check needs each strategy version's band: make the missing ones in the background.
      docker rm -f osprey-bands >/dev/null 2>&1 || true
      docker compose --profile bands run -d --name osprey-bands bands >/dev/null &&
        say "Making the live vs backtest bands in the background (a few minutes): sudo docker logs -f osprey-bands"
      next_steps "${addr##*:}"
      return 0
    fi
    sleep 5
  done
  docker compose ps
  die "the API did not answer within 5 minutes. See: cd $src && sudo docker compose logs api"
}

named_tunnel_set() {
  grep -q '^CLOUDFLARE_TUNNEL_TOKEN=.' "$ENV_FILE" && grep -q '^PUBLIC_URL=https://.' "$ENV_FILE"
}

use_public_url() { # with a fixed address, Alpaca's sign-in returns there (README: "A fixed web address")
  named_tunnel_set || return 0
  local url
  url=$(sed -n 's|^PUBLIC_URL=\(https://[^/]*\).*|\1|p' "$ENV_FILE" | tail -n 1)
  set_value ALPACA_REDIRECT_URI "$url/api/brokers/alpaca/callback"
  echo "Fixed address: $url (Alpaca's sign-in returns to $url/api/brokers/alpaca/callback)."
}

add_secret_if_missing() {
  grep -q "^$1=." "$ENV_FILE" && return 0
  sed -i "/^$1=/d" "$ENV_FILE"
  printf '%s=%s\n' "$1" "$(openssl rand -hex 32)" >>"$ENV_FILE"
}

# Osprey's Alpaca paper key, asked for once on the screen (never printed, never logged) and kept in $ENV_FILE.
# Paper keys only (they start with PK): test money only. To change it, delete both ALPACA_API_ lines and run again.
ask_alpaca_key_if_missing() {
  grep -q '^ALPACA_API_KEY_ID=.' "$ENV_FILE" && grep -q '^ALPACA_API_SECRET_KEY=.' "$ENV_FILE" && return 0
  local off="Stocks are off: no Alpaca paper key yet. Run this again to add it (deploy/devbox/README.md, Stocks)."
  # Piped through curl, the script's own input is the script, so ask on the terminal itself.
  if ! { exec 3</dev/tty; } 2>/dev/null; then echo "$off"; return 0; fi
  local key secret
  printf '\nStocks use an Alpaca paper key (alpaca.markets, Paper Trading, API Keys).\n'
  read -r -u 3 -p "Paste the Alpaca paper Key (starts with PK), or press Enter to skip: " key || key=""
  key="${key//[[:space:]]/}"
  if [ -z "$key" ]; then exec 3<&-; echo "$off"; return 0; fi
  if ! [[ "$key" =~ ^PK[A-Za-z0-9]+$ ]]; then
    exec 3<&-; echo "That is not a paper key (it should start with PK). Nothing was saved. $off"; return 0
  fi
  read -r -s -u 3 -p "Paste the Alpaca paper Secret (it stays hidden), then press Enter: " secret || secret=""
  echo
  exec 3<&-
  secret="${secret//[[:space:]]/}"
  if ! [[ "$secret" =~ ^[A-Za-z0-9]+$ ]]; then
    echo "The secret was empty or had unexpected characters. Nothing was saved. $off"; return 0
  fi
  set_secret ALPACA_API_KEY_ID "$key"
  set_secret ALPACA_API_SECRET_KEY "$secret"
  echo "Alpaca paper key saved in $ENV_FILE. Stocks are on after the restart below."
}

# Real money for crypto, the owner only (deploy/devbox/README.md, Real money for crypto): asked on the screen once the
# owner's Privy DID is set (REAL_MONEY_PRIVY_DID) and while any of these is missing. Secrets are read without showing
# them, never printed or logged, and kept only in $ENV_FILE. Enter skips one (crypto stays off). To change one, delete
# its line and run this again. New setups start in a dry run (REAL_MONEY_CRYPTO_DRY_RUN=1: no swap is signed).
ask_real_crypto_if_missing() {
  grep -q '^REAL_MONEY_PRIVY_DID=did:privy:.' "$ENV_FILE" || return 0
  local names=(PRIVY_APP_SECRET PRIVY_AUTH_KEY PRIVY_AUTH_KEY_ID PRIVY_POLICY_OWNER_ID ZEROX_API_KEY
    BASE_MAINNET_RPC_URL)
  local missing=() name
  for name in "${names[@]}"; do grep -q "^$name=." "$ENV_FILE" || missing+=("$name"); done
  add_if_missing REAL_MONEY_CRYPTO_MAX_TRADE_USD 100
  add_if_missing REAL_MONEY_CRYPTO_MAX_TOTAL_USD 500
  add_if_missing REAL_MONEY_CRYPTO_MAX_DAY_USD 1000
  add_if_missing REAL_MONEY_CRYPTO_DRY_RUN 1
  [ ${#missing[@]} -gt 0 ] || return 0
  local off="Real money for crypto stays off until these are set: ${missing[*]}. Run this again to add them."
  if ! { exec 3</dev/tty; } 2>/dev/null; then echo "$off"; return 0; fi
  printf '\nReal money for crypto (you only) needs: %s.\n' "${missing[*]}"
  echo "Press Enter at any question to skip it for now."
  for name in "${missing[@]}"; do
    case "$name" in
      PRIVY_APP_SECRET) ask_secret "$name" "the Privy App Secret (Privy dashboard, App settings)" \
        '^[A-Za-z0-9_.-]{16,}$' ;;
      PRIVY_AUTH_KEY) ask_secret "$name" "the osprey-signer private key (it starts with wallet-auth:)" \
        '^(wallet-auth:)?[A-Za-z0-9+/]{40,}={0,2}$' ;;
      ZEROX_API_KEY) ask_secret "$name" "the 0x API key (dashboard.0x.org)" '^[A-Za-z0-9_-]{8,}$' ;;
      BASE_MAINNET_RPC_URL) ask_secret "$name" "the Base mainnet RPC URL (it holds a key)" \
        '^https://[A-Za-z0-9._~:/?&=%+-]+$' ;;
      PRIVY_AUTH_KEY_ID) ask_public "$name" "the osprey-signer key quorum ID (Privy, Authorization keys)" ;;
      PRIVY_POLICY_OWNER_ID) ask_public "$name" "the osprey-policy-owner key quorum ID (Privy dashboard)" ;;
    esac
  done
  exec 3<&-
  echo "Next: make Osprey's Privy policy with: sudo bash $src_dir/deploy/devbox/privy-policy.sh"
}

# SnapTrade (customers' own brokers), asked for once the owner's Privy DID is set. Enter skips it; it stays off. Only the
# owner sees it until SNAPTRADE_FOR=all is added to $ENV_FILE.
ask_snaptrade_if_missing() {
  grep -q '^REAL_MONEY_PRIVY_DID=did:privy:.' "$ENV_FILE" || return 0
  grep -q '^SNAPTRADE_CLIENT_ID=.' "$ENV_FILE" && grep -q '^SNAPTRADE_CONSUMER_KEY=.' "$ENV_FILE" && return 0
  local off="Connecting other brokers stays off until the SnapTrade keys are set. Run this again to add them."
  if ! { exec 3</dev/tty; } 2>/dev/null; then echo "$off"; return 0; fi
  printf '\nConnecting other brokers (you only, for now) needs your SnapTrade keys (dashboard.snaptrade.com, API keys).\n'
  ask_public SNAPTRADE_CLIENT_ID "the SnapTrade Client ID"
  if grep -q '^SNAPTRADE_CLIENT_ID=.' "$ENV_FILE"; then
    ask_secret SNAPTRADE_CONSUMER_KEY "the SnapTrade Consumer key" '^[A-Za-z0-9_-]{16,}$'
  fi
  exec 3<&-
}

# The nightly database copy (deploy/devbox/backup.sh): 03:17 UTC, into $base/backups, the newest 14 kept; a copy to S3
# too only when BACKUP_S3_BUCKET is set in $ENV_FILE. Rewritten on every install, so it follows the code.
add_backup_cron() {
  cat >/etc/cron.d/osprey-backup <<CRON
# Osprey: a copy of the database every night (deploy/devbox/backup.sh). Written by deploy/devbox/install.sh.
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
17 3 * * * root OSPREY_DIR=${ENV_FILE%/.env} bash $src_dir/deploy/devbox/backup.sh >>/var/log/osprey-backup.log 2>&1
CRON
  chmod 644 /etc/cron.d/osprey-backup
  echo "Nightly database copy: 03:17 UTC into ${ENV_FILE%/.env}/backups (log: /var/log/osprey-backup.log)."
}

ask_secret() { # name, what, pattern: read from the terminal without showing it; saved only when it fits the pattern
  local value
  read -r -s -u 3 -p "Paste $2, then press Enter (it stays hidden): " value || value=""
  echo
  value="${value//[[:space:]]/}"
  if [ -z "$value" ]; then echo "Skipped $1."; return 0; fi
  if [[ "$value" =~ $3 ]]; then
    set_secret "$1" "$value"
    echo "$1 saved."
  else
    echo "That doesn't look like $2. Nothing was saved."
  fi
}

ask_public() { # name, what: a public ID (shown as typed)
  local value
  read -r -u 3 -p "Paste $2, or press Enter to skip: " value || value=""
  value="${value//[[:space:]]/}"
  if [ -z "$value" ]; then echo "Skipped $1."; return 0; fi
  if [[ "$value" =~ ^[A-Za-z0-9_-]+$ ]]; then
    set_value "$1" "$value"
    echo "$1 saved."
  else
    echo "That doesn't look like $2. Nothing was saved."
  fi
}

set_secret() { # replaces the line without passing the value through sed
  sed -i "/^$1=/d" "$ENV_FILE"
  printf '%s=%s\n' "$1" "$2" >>"$ENV_FILE"
}

add_if_missing() {
  grep -q "^$1=" "$ENV_FILE" || printf '%s=%s\n' "$1" "$2" >>"$ENV_FILE"
}

set_value() {
  if grep -q "^$1=" "$ENV_FILE"; then
    sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE"
  else
    printf '%s=%s\n' "$1" "$2" >>"$ENV_FILE"
  fi
}

public_line() {
  if named_tunnel_set; then
    echo "Fixed address (phone, any browser): $(sed -n 's|^PUBLIC_URL=||p' "$ENV_FILE" | tail -n 1)"
  fi
}

next_steps() {
  local port="$1" id=""
  # This box's instance ID, for the port-forward command (AWS instance metadata; empty elsewhere).
  local token
  token=$(curl -fsS --noproxy '*' --max-time 2 -X PUT http://169.254.169.254/latest/api/token \
    -H 'X-aws-ec2-metadata-token-ttl-seconds: 60' 2>/dev/null) &&
    id=$(curl -fsS --noproxy '*' --max-time 2 -H "X-aws-ec2-metadata-token: $token" \
      http://169.254.169.254/latest/meta-data/instance-id 2>/dev/null) || true
  cat <<MSG

Osprey is running on this box (test money, except the owner's real-money stocks when set up): the API and web app on port $port, seven engines, Postgres.

Next, on your computer (needs the AWS CLI and its Session Manager plugin; see deploy/devbox/README.md):
  aws ssm start-session --target ${id:-<instance id>} --document-name AWS-StartPortForwardingSession --parameters "portNumber=$port,localPortNumber=8000" --profile osprey-dev --region us-east-1
then open http://localhost:8000 and keep that window open while you use it.

$(public_line)
For a phone, or a browser without AWS tools:  sudo bash $PWD/deploy/devbox/tunnel.sh
Logs:    cd $PWD && sudo docker compose logs -f api
Bands:   live vs backtest ranges are made after each update: sudo docker logs -f osprey-bands
Backups: every night at 03:17 UTC into ${ENV_FILE%/.env}/backups; a copy now: sudo bash $PWD/deploy/devbox/backup.sh
Update:  run the same install command again.
MSG
}

main "$@"
