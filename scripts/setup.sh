#!/usr/bin/env bash
# Creates .env from .env.example with random secrets and API keys (keeps an existing .env).
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -f .env ]; then echo ".env already exists — leaving it alone."; exit 0; fi
rand() { openssl rand -hex "${1:-24}"; }
cp .env.example .env
sed -i.bak \
  -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(rand 16)|" \
  -e "s|^EVENT_LOG_TOKEN=.*|EVENT_LOG_TOKEN=$(rand)|" \
  -e "s|^API_KEYS=.*|API_KEYS=rakazo:$(rand):write,chat:$(rand):read,screen:$(rand):read|" .env
rm -f .env.bak
echo "Created .env. API keys:"
grep -E '^(EVENT_LOG_TOKEN|API_KEYS)=' .env
echo "Give the 'rakazo' key to Rakazo's event-log tool (MCP or OpenAPI)."
