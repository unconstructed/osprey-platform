#!/bin/bash
# First-boot setup for the dev box (runs once, as root, via cloud-init).
# Installs Docker and starts Postgres and Valkey. The Postgres password is
# generated here and never leaves the box. Log: /var/log/cloud-init-output.log
set -euo pipefail

# The fixed public address is attached a few seconds after boot; wait for the
# internet (up to 10 minutes) before installing anything.
for _ in $(seq 1 120); do
  curl -fsS -o /dev/null --max-time 5 https://ubuntu.com && break
  sleep 5
done

export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y docker.io docker-compose-v2
systemctl enable --now docker

# 2 GB of swap on top of the 2 GB of memory.
if [ ! -f /swapfile ]; then
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

mkdir -p /opt/osprey
cd /opt/osprey

# Passwords: generated once, readable by root only. DATABASE_URL and REDIS_URL
# are for containers on this box (host names "postgres" and "valkey").
if [ ! -f .env ]; then
  umask 077
  PW=$(openssl rand -hex 24)
  cat > .env <<EOF
POSTGRES_USER=osprey
POSTGRES_PASSWORD=$PW
POSTGRES_DB=osprey
DATABASE_URL=postgresql://osprey:$PW@postgres:5432/osprey
REDIS_URL=redis://valkey:6379/0
EOF
  umask 022
fi

# Ports are published on 127.0.0.1 only: reachable from the box, never from outside.
cat > compose.yaml <<'YAML'
services:
  postgres:
    image: postgres:17
    restart: unless-stopped
    env_file: .env
    ports:
      - "127.0.0.1:5432:5432"
    volumes:
      - pgdata:/var/lib/postgresql/data

  valkey:
    image: valkey/valkey:8.0
    restart: unless-stopped
    command: ["valkey-server", "--appendonly", "yes"] # survives restarts (Nautilus crash recovery)
    ports:
      - "127.0.0.1:6379:6379"
    volumes:
      - valkeydata:/data

volumes:
  pgdata:
  valkeydata:
YAML

docker compose up -d
