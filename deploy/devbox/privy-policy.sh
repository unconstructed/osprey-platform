#!/bin/bash
# Makes Osprey's Privy policy for real money for crypto (the owner only; deploy/devbox/README.md) and sets
# PRIVY_POLICY_ID in /opt/osprey/.env, then restarts the API with it. Run as root through Session Manager, after
# install.sh has the Privy settings:
#
#   sudo bash /opt/osprey/src/deploy/devbox/privy-policy.sh
#
# It uses the Privy App Secret only (never Osprey's signing key). The policy and its 24-hour limits are owned by
# PRIVY_POLICY_OWNER_ID (the osprey-policy-owner key quorum, whose private key never comes to this box), so nothing on
# the box can change them. It allows only exact approvals to 0x's AllowanceHolder and AllowanceHolder.exec on Base,
# with value 0, within limits made from the caps and Coinbase's prices now (realcrypto/policy.py). To change the caps
# or after a big price move: turn crypto off in the app first, change the caps in .env, run this, then turn crypto on
# again. It starts the API from .env as it is now first, so the policy is made from the caps you just set.
set -euo pipefail

die() { printf '\nStopped: %s\n' "$*" >&2; exit 1; }

base="${OSPREY_DIR:-/opt/osprey}"
ENV_FILE="$base/.env"
[ "$(id -u)" = 0 ] || die "run this as root (sudo bash)."
[ -f "$ENV_FILE" ] || die "$ENV_FILE is missing. Run install.sh first."
cd "$base/src"

policy() { docker compose exec -T api python -m osprey_api.realcrypto.policy "$@"; }

printf '\n== Starting the API with the settings in .env now\n'
docker compose up -d --wait api || die "the API didn't start; see: docker compose logs api"

printf '\n== The limits Osprey'"'"'s Privy policy would set\n'
policy plan || die "the policy can't be made yet (see above)."

if ! { exec 3</dev/tty; } 2>/dev/null; then die "run this in a terminal (it asks before making the policy)."; fi
if grep -q '^PRIVY_POLICY_ID=.' "$ENV_FILE"; then
  echo "A policy is set already. A new one replaces it. Turn crypto off in the app before you go on; turn it on again after."
fi
read -r -u 3 -p "Type MAKE to make this policy in Privy: " answer || answer=""
exec 3<&-
[ "$answer" = MAKE ] || die "nothing was made."

printf '\n== Making the policy in Privy\n'
out=$(policy create) || { printf '%s\n' "$out"; die "the policy wasn't made."; }
printf '%s\n' "$out" | grep -v '^PRIVY_POLICY_ID=' || true
id=$(printf '%s\n' "$out" | sed -n 's/^PRIVY_POLICY_ID=\([A-Za-z0-9_-]\{1,100\}\)$/\1/p' | tail -1)
[ -n "$id" ] || die "Privy didn't give the new policy's ID."

sed -i '/^PRIVY_POLICY_ID=/d' "$ENV_FILE"
printf 'PRIVY_POLICY_ID=%s\n' "$id" >>"$ENV_FILE"
echo "PRIVY_POLICY_ID is set to $id."

printf '\n== Restarting the API with it\n'
docker compose up -d api
cat <<MSG

Done. Next:
  1. Check everything:  cd $base/src && sudo docker compose exec api python -m osprey_api.realcrypto.check
  2. In the app (REAL MONEY > Account), turn crypto on: it adds Osprey's key to your wallet with this policy.
     If it was on and you didn't turn it off first, turn it off and on again now.
  3. Run the check again: the last line must say the policy refused a call Osprey never makes.
MSG
