#!/bin/bash
# Copies of Osprey's database on the dev box (deploy/devbox/README.md, Backups; docs/real-money-crypto.md). Strategies,
# rules, Activity and the real-money books live only in this database; the coins themselves are on Base.
#
#   sudo bash /opt/osprey/src/deploy/devbox/backup.sh                  make a copy now (cron does it every night)
#   sudo bash /opt/osprey/src/deploy/devbox/backup.sh test             restore the newest copy into a scratch database,
#                                                                      count a few tables, then delete the scratch copy
#   sudo bash /opt/osprey/src/deploy/devbox/backup.sh restore <file>   replace the database with a copy (asks first)
#
# A copy is /opt/osprey/backups/osprey-<UTC time>.dump (pg_dump's own format, readable by root only), checked by
# reading it back; the newest 14 are kept. Only when BACKUP_S3_BUCKET is set in /opt/osprey/.env (off by default: a few
# cents a month, the owner's call) is it also copied to s3://<bucket>/osprey-dev/, with the box's own AWS role. The
# .env (secrets) is never copied anywhere. install.sh runs this every night at 03:17 UTC (/etc/cron.d/osprey-backup;
# log: /var/log/osprey-backup.log).
set -euo pipefail

base="${OSPREY_DIR:-/opt/osprey}"
ENV_FILE="$base/.env"
dir="$base/backups"
KEEP=14
SCRATCH=osprey_restore_test

stamp() { date -u +%Y-%m-%dT%H:%M:%SZ; }
die() { printf '%s backup: stopped: %s\n' "$(stamp)" "$*" >&2; exit 1; }
setting() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -1; }

[ "$(id -u)" = 0 ] || die "run this as root (sudo bash)."
[ -f "$ENV_FILE" ] || die "$ENV_FILE is missing."
cd "$base/src" # compose.yaml and its .env
user="$(setting POSTGRES_USER)"
user="${user:-osprey}"
db="$(setting POSTGRES_DB)"
db="${db:-osprey}"

pg() { docker compose exec -T postgres "$@"; } # a Postgres tool inside the postgres container; stdin passes through

backup() {
  umask 077
  mkdir -p "$dir"
  chmod 700 "$dir"
  local name tmp
  name="osprey-$(date -u +%Y%m%dT%H%M%SZ).dump"
  tmp="$dir/.$name.part"
  trap 'rm -f "$tmp"' EXIT
  pg pg_dump -U "$user" -d "$db" --format=custom >"$tmp" || die "pg_dump failed (is Postgres running?)."
  pg pg_restore --list <"$tmp" >/dev/null || die "the new copy can't be read back; the older copies are kept."
  mv "$tmp" "$dir/$name"
  trap - EXIT
  # The newest KEEP copies stay (the names sort by time).
  find "$dir" -maxdepth 1 -name 'osprey-*.dump' | sort | head -n "-$KEEP" | xargs -r rm -f
  printf '%s backup: ok %s (%s bytes)\n' "$(stamp)" "$name" "$(stat -c %s "$dir/$name")"
  local bucket
  bucket="$(setting BACKUP_S3_BUCKET)"
  [ -n "$bucket" ] || return 0
  [[ "$bucket" =~ ^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$ ]] || die "BACKUP_S3_BUCKET is not a bucket name."
  # The AWS CLI in Docker (the box doesn't install it), on the host network so it can use the box's role.
  docker run --rm --network host -e AWS_DEFAULT_REGION=us-east-1 -v "$dir:/backups:ro" amazon/aws-cli \
    s3 cp "/backups/$name" "s3://$bucket/osprey-dev/$name" --only-show-errors ||
    die "the copy to S3 failed (the copy on the box is kept). Check the bucket and the box role's permission."
  printf '%s backup: copied to s3://%s/osprey-dev/%s\n' "$(stamp)" "$bucket" "$name"
}

newest() { find "$dir" -maxdepth 1 -name 'osprey-*.dump' 2>/dev/null | sort | tail -n 1; }

restore_test() {
  local file
  file="$(newest)"
  [ -n "$file" ] || die "no copy in $dir yet. Make one first: sudo bash $0"
  echo "Restoring $(basename "$file") into a scratch database ($SCRATCH); the real one isn't touched."
  pg dropdb -U "$user" --if-exists "$SCRATCH"
  pg createdb -U "$user" "$SCRATCH"
  if ! pg pg_restore -U "$user" -d "$SCRATCH" --no-owner --exit-on-error <"$file"; then
    pg dropdb -U "$user" --if-exists "$SCRATCH"
    die "the copy didn't restore."
  fi
  pg psql -U "$user" -d "$SCRATCH" -v ON_ERROR_STOP=1 -At -F ' ' -c "
    SELECT 'users', count(*) FROM users UNION ALL SELECT 'ledger', count(*) FROM ledger
    UNION ALL SELECT 'fills', count(*) FROM fills UNION ALL SELECT 'subscriptions', count(*) FROM subscriptions" ||
    { pg dropdb -U "$user" --if-exists "$SCRATCH"; die "the restored copy can't be read."; }
  pg dropdb -U "$user" "$SCRATCH"
  echo "Restore test OK: the copy restores and reads back. The scratch database is deleted."
}

restore() {
  local file="${1:-}"
  [ -n "$file" ] && [ -f "$file" ] || die "name a copy: sudo bash $0 restore $dir/osprey-<time>.dump"
  pg pg_restore --list <"$file" >/dev/null || die "$file isn't a copy pg_restore can read."
  { exec 3</dev/tty; } 2>/dev/null || die "run this in a terminal (it asks before replacing anything)."
  cat <<MSG

This replaces the whole database with $(basename "$file"): every account, trade, strategy, rule and Activity line
made since then is lost (a copy of the database as it is now is made first). The coins on Base don't change.
Real money for crypto starts in a dry run afterwards (REAL_MONEY_CRYPTO_DRY_RUN=1: nothing is signed).
MSG
  local answer
  read -r -u 3 -p "Type RESTORE to go on: " answer || answer=""
  exec 3<&-
  [ "$answer" = RESTORE ] || die "nothing was changed."
  # The chosen copy is held aside first: the copy made next prunes the oldest, which may be the chosen one.
  local keep chosen
  chosen="$(basename "$file")"
  keep="$dir/.restore-$chosen"
  cp --preserve "$file" "$keep" || die "the chosen copy can't be held aside; nothing was changed."
  trap 'rm -f "$keep"' EXIT
  file="$keep"
  echo "First, a copy of the database as it is now:"
  backup
  trap 'rm -f "$keep"' EXIT
  [ -f "$file" ] || die "the copy to restore is gone; nothing was changed."
  # Nothing may sign while the books are older than the chain: the swap worker would carry on from them.
  sed -i '/^REAL_MONEY_CRYPTO_DRY_RUN=/d' "$ENV_FILE"
  printf 'REAL_MONEY_CRYPTO_DRY_RUN=1\n' >>"$ENV_FILE"
  docker compose stop
  docker compose up -d --wait postgres
  pg psql -U "$user" -d "$db" -v ON_ERROR_STOP=1 -q -c 'SET client_min_messages TO warning' \
    -c 'DROP SCHEMA public CASCADE' -c 'CREATE SCHEMA public'
  pg pg_restore -U "$user" -d "$db" --no-owner --exit-on-error --single-transaction <"$file" ||
    die "the restore failed. The database is empty now: restore the copy made a moment ago the same way."
  rm -f "$keep"
  trap - EXIT
  docker compose up -d
  cat <<MSG

Restored $chosen. The API and engines are starting.
Next (docs/real-money-crypto.md, Backups and restore):
  1. If real money for crypto is set up: in the app, Real money, Account, turn crypto off. Then wait about 20
     minutes: the wallet check books what changed on Base since the copy as Received on Base or Sent from Base.
  2. Check Activity and Crypto (Account, Osprey, Crypto). Then set REAL_MONEY_CRYPTO_DRY_RUN=0 in $ENV_FILE when you are ready,
     restart the API (cd $base/src && sudo docker compose up -d api) and turn crypto on again (type REAL MONEY).
MSG
}

case "${1:-}" in
  "") backup ;;
  test) restore_test ;;
  restore) restore "${2:-}" ;;
  *) die "use: $0 [test | restore <file>]" ;;
esac
