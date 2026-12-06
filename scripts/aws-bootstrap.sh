#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu 24.04 server (AWS EC2, any region) for the AI Frontline Worker.
# Run as the default user (ubuntu) on the server:
#   curl -fsSL https://raw.githubusercontent.com/VariPhiGen/ai-frontline-worker/main/scripts/aws-bootstrap.sh -o bootstrap.sh
#   DOMAIN=afw.example.com EMAIL=you@example.com bash bootstrap.sh
# For a private repo, clone it yourself first (git clone … ~/ai-frontline-worker) and run this script from inside it.
#
# DOMAIN  the name that points at this server (an A record to its Elastic IP). Needed for HTTPS.
# EMAIL   for Let's Encrypt certificate notices.
# DEMO=1  also start the sample enterprise (mock VMS, Home Assistant, ERP…) for demos.
set -eo pipefail
REPO_URL="${REPO_URL:-https://github.com/VariPhiGen/ai-frontline-worker.git}"
DIR="${DIR:-$HOME/ai-frontline-worker}"
: "${DOMAIN:?Set DOMAIN=your.domain (an A record pointing at this server)}"
: "${EMAIL:?Set EMAIL=you@company.com (for the HTTPS certificate)}"

echo "== 1/6 Docker =="
if ! command -v docker >/dev/null; then
  sudo apt-get update -y
  sudo apt-get install -y ca-certificates curl git openssl
  sudo install -m 0755 -d /etc/apt/keyrings
  sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
  sudo apt-get update -y
  sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  sudo usermod -aG docker "$USER"
fi
DOCKER="docker"; docker info >/dev/null 2>&1 || DOCKER="sudo docker"

echo "== 2/6 Swap (helps small servers build images) =="
if ! swapon --show | grep -q .; then
  sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile >/dev/null && sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

echo "== 3/6 Code =="
if [ -f "./docker-compose.yml" ] && [ -d "./services/brain" ]; then DIR="$PWD"
elif [ -d "$DIR/.git" ]; then git -C "$DIR" pull --ff-only
else git clone "$REPO_URL" "$DIR"; fi
cd "$DIR"

echo "== 4/6 Settings (.env) =="
bash scripts/setup.sh
set_env() { if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else echo "$1=$2" >> .env; fi; }
set_env PUBLIC_DOMAIN "$DOMAIN"
set_env CADDY_TLS "$EMAIL"
set_env BIND_ADDR 127.0.0.1
set_env CHAT_PUBLIC_URL "https://$DOMAIN"
set_env BRAIN_PUBLIC_URL "https://$DOMAIN"
set_env EVENT_LOG_PUBLIC_URL "https://$DOMAIN:8443"
set_env APP_LOGIN on
if [ "${DEMO:-0}" = "1" ]; then set_env COMPOSE_PROFILES "https,mocks"; set_env COMPOSE_FILE "docker-compose.yml:docker-compose.demo.yml"; else set_env COMPOSE_PROFILES "https"; fi

echo "== 5/6 Build and start =="
$DOCKER compose up -d --build

echo "== 6/6 Nightly database backup (03:30, keeps 14 days) =="
( crontab -l 2>/dev/null | grep -v 'scripts/backup.sh' ; echo "30 3 * * * $DIR/scripts/backup.sh >> $DIR/backups/backup.log 2>&1" ) | crontab -

echo
echo "Done. Open https://$DOMAIN  (the certificate can take a minute the first time)."
grep -E '^ADMIN_(USERNAME|PASSWORD)=' .env | sed 's/^/  /'
echo "Then: Settings → Model → add your Claude API key → Test → Save."
echo "WhatsApp webhook: https://$DOMAIN/channels/whatsapp   Telegram: Settings → Channels → Connect"
