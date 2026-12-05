#!/usr/bin/env bash
# Run on the site server (no internet needed). Loads the saved images and starts everything.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f offline/images.tar ] || { echo "offline/images.tar not found — run scripts/offline-bundle.sh on a machine with internet"; exit 1; }
docker load -i offline/images.tar
[ -f .env ] || ./scripts/setup.sh
if [ -f offline/llm-models.tgz ]; then
  docker compose --profile llm create llm >/dev/null
  vol=$(docker volume ls -q | grep '_llm-models$' | head -1)
  docker run --rm -v "$vol:/m" -v "$PWD/offline:/in" alpine:3 sh -c 'tar -C /m -xzf /in/llm-models.tgz'
fi
docker compose up -d --no-build --pull never
echo "Started. Check:  ./scripts/onprem-check.sh"
