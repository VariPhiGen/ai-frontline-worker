#!/usr/bin/env bash
# Installs Rakazo from its own published Docker images into rakazo/runtime/.
# Pin the version: RAKAZO_REF=<release tag> ./install.sh   (default: main)
set -euo pipefail
REF="${RAKAZO_REF:-main}"
DIR="$(cd "$(dirname "$0")" && pwd)/runtime"
mkdir -p "$DIR" && cd "$DIR"
if [ "$REF" = "main" ]; then
  echo "WARNING: installing Rakazo from 'main'. Pin a release tag before the event: RAKAZO_REF=v0.15.0 ./install.sh"
fi
curl -fsSLO "https://raw.githubusercontent.com/elie222/rakazo/${REF}/infra/compose/install-images.sh"
bash install-images.sh
grep -q '^MCP_ALLOW_PRIVATE_ENDPOINT=' .env 2>/dev/null || echo 'MCP_ALLOW_PRIVATE_ENDPOINT=true' >> .env
echo
echo "Rakazo should be at http://127.0.0.1:5173 — next: follow rakazo/SETUP.md from step 2."
