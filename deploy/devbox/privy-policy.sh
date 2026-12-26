#!/bin/bash
# Real money for crypto (deploy/devbox/README.md): picks the coins, makes Osprey's Privy policy (the lock on what
# Osprey's key can do), sets REAL_MONEY_CRYPTO_COINS and PRIVY_POLICY_ID in /opt/osprey/.env, restarts the API and runs
# the check. Run as root through Session Manager, after install.sh has the Privy settings:
#
#   sudo bash /opt/osprey/src/deploy/devbox/privy-policy.sh
#
# The coins: of the ones traded now (every coin on Osprey's list, the first time), those priced close to Coinbase on
# Base today (realcrypto/liquidity.py). It uses the Privy App Secret only, never Osprey's signing key. The policy is
# owned by PRIVY_POLICY_OWNER_ID (the osprey-policy-owner key quorum, whose private key never comes to this box), so
# nothing on the box can change it. What it allows: realcrypto/policy.py. Needed again when the coins or the cap on a
# swap change: turn crypto off in the app first, change .env, run this, then turn crypto on again.
set -euo pipefail

die() { printf '\nStopped: %s\n' "$*" >&2; exit 1; }

base="${OSPREY_DIR:-/opt/osprey}"
ENV_FILE="$base/.env"
[ "$(id -u)" = 0 ] || die "run this as root (sudo bash)."
[ -f "$ENV_FILE" ] || die "$ENV_FILE is missing. Run install.sh first."
cd "$base/src"

coins=""
crypto() { docker compose exec -T -e REAL_MONEY_CRYPTO_COINS="$coins" api python -m "osprey_api.realcrypto.$1" "${@:2}"; }

set_line() { # name, value: replaces the line in .env
  sed -i "/^$1=/d" "$ENV_FILE"
  printf '%s=%s\n' "$1" "$2" >>"$ENV_FILE"
}

printf '\n== Starting the API with the settings in .env now\n'
docker compose up -d --wait api || die "the API didn't start; see: docker compose logs api"

printf '\n== Which coins trade close to Coinbase'"'"'s price on Base today\n'
coins=$(sed -n 's/^REAL_MONEY_CRYPTO_COINS=//p' "$ENV_FILE" | tail -n 1)
out=$(crypto liquidity ${coins:+now}) || true # it answers 1 when some coin doesn't pass
printf '%s\n' "$out" | grep -v '^REAL_MONEY_CRYPTO_COINS=' || true
coins=$(printf '%s\n' "$out" | sed -n 's/^REAL_MONEY_CRYPTO_COINS=\([A-Z0-9,]\{1,400\}\)$/\1/p' | tail -n 1)
for need in BTC ETH; do
  case ",$coins," in *",$need,"*) ;; *) die "$need didn't pass, so nothing was changed. Try again in a few minutes." ;; esac
done

printf '\n== What Osprey'"'"'s Privy policy would allow\n'
crypto policy plan || die "the policy can't be made yet (see above)."

if ! { exec 3</dev/tty; } 2>/dev/null; then die "run this in a terminal (it asks before making the policy)."; fi
if grep -q '^PRIVY_POLICY_ID=.' "$ENV_FILE"; then
  echo "A policy is set already. This one replaces it, and crypto turns off until you turn it on again in the app."
fi
read -r -u 3 -p "Type MAKE to make this policy in Privy: " answer || answer=""
exec 3<&-
[ "$answer" = MAKE ] || die "nothing was made or changed."

printf '\n== Making the policy in Privy\n'
out=$(crypto policy create) || { printf '%s\n' "$out"; die "the policy wasn't made."; }
id=$(printf '%s\n' "$out" | sed -n 's/^PRIVY_POLICY_ID=\([A-Za-z0-9_-]\{1,100\}\)$/\1/p' | tail -n 1)
[ -n "$id" ] || die "Privy didn't give the new policy's ID."
set_line REAL_MONEY_CRYPTO_COINS "$coins"
set_line PRIVY_POLICY_ID "$id"
echo "Made. The coins and the policy's ID are saved in $ENV_FILE."

printf '\n== Restarting the API with it, then the check\n'
docker compose up -d --wait api || die "the API didn't start; see: docker compose logs api"
crypto check || die "the check found a problem (see above). If crypto was still on in the app, turn it off, then run this again."
cat <<MSG

Done. Now turn crypto on in the app (Account, Your wallet on Base): it puts Osprey's key on your wallet with this
policy. If it was still on, turn it off first. Then run the check once more, for its last lines:

  cd $base/src && sudo docker compose exec api python -m osprey_api.realcrypto.check
MSG
