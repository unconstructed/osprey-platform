#!/bin/bash
# A public https address for the dev box's web app, for a phone or any browser without AWS tools: a free Cloudflare
# quick tunnel (no account). Demo works there. Live (Privy login) works only after the address is added to Privy's
# allowed domains, and the address changes every time the tunnel starts. Demo only; never real money: the API refuses
# real money (crypto and stocks) for any request that came through Cloudflare (403 real_money_local_only). While real
# money is set up, don't add this address to Privy's allowed domains.
#   sudo bash /opt/osprey/src/deploy/devbox/tunnel.sh        start it (or show the address if it is running)
#   sudo bash /opt/osprey/src/deploy/devbox/tunnel.sh stop   stop it
set -euo pipefail
cd "${OSPREY_DIR:-/opt/osprey}/src"

if [ "${1:-start}" = stop ]; then
  docker compose --profile tunnel rm -sf tunnel
  echo "Tunnel stopped; the address no longer works."
  exit 0
fi

docker compose --profile tunnel up -d tunnel
for _ in $(seq 1 30); do
  # The address in the tunnel's log since it last started: an address from before a restart no longer works
  # (api.trycloudflare.com is where it asks for one, not the address).
  started=$(docker inspect -f '{{.State.StartedAt}}' "$(docker compose --profile tunnel ps -q tunnel)" 2>/dev/null || true)
  url=$(docker compose --profile tunnel logs --since "${started:-1m}" tunnel 2>/dev/null |
    grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' | grep -v '^https://api\.' | tail -n 1 || true)
  if [ -n "$url" ]; then
    cat <<MSG

The web app is at: $url
Anyone with this address can use the app (Demo only; real money is refused here). Stop it with: sudo bash $0 stop
For Live login, add the address in the Privy dashboard (allowed domains). It changes each time the tunnel starts.
MSG
    if grep -q '^REAL_MONEY_PRIVY_DID=.' "${OSPREY_DIR:-/opt/osprey}/.env" 2>/dev/null; then
      echo "Real money is set up on this box: don't add this address to Privy's allowed domains, and stop the tunnel when done."
    fi
    exit 0
  fi
  sleep 2
done
echo "No address yet. See: cd $PWD && sudo docker compose --profile tunnel logs tunnel" >&2
exit 1
