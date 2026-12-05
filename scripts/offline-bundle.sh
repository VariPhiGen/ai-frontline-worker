#!/usr/bin/env bash
# Run on a machine WITH internet. Builds our images and saves every image the site needs
# (ours, Postgres, Caddy, Ollama, Rakazo) into offline/ so the site can run with no internet.
#   ./scripts/offline-bundle.sh            # our stack + Postgres + Caddy + Ollama
#   WITH_RAKAZO=1 ./scripts/offline-bundle.sh   # also Rakazo's images (run rakazo/install.sh first)
#   LLM_MODELS="qwen3:8b" ./scripts/offline-bundle.sh   # also export pulled Ollama models
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p offline
export COMPOSE_PROFILES=mocks,https,llm
docker compose build
docker compose pull db https llm
docker pull alpine:3
images=$(docker compose config --images | sort -u)$'\n'alpine:3
if [ "${WITH_RAKAZO:-0}" = "1" ]; then
  [ -f rakazo/runtime/.env ] || { echo "Run rakazo/install.sh first"; exit 1; }
  rk=$(cd rakazo/runtime && docker compose --env-file .env $(ls docker-compose*.yml | sed 's/^/-f /') config --images 2>/dev/null | sort -u)
  images="$images"$'\n'"$rk"
fi
echo "$images" > offline/images.txt
echo "Saving $(echo "$images" | wc -l) images to offline/images.tar …"
docker save -o offline/images.tar $images
if [ -n "${LLM_MODELS:-}" ]; then
  docker compose up -d llm
  for m in $LLM_MODELS; do docker compose exec -T llm ollama pull "$m"; done
  docker run --rm -v "$(docker compose config --format json | python3 -c 'import sys,json;print(json.load(sys.stdin)["name"])')_llm-models:/m" -v "$PWD/offline:/out" alpine:3 tar -C /m -czf /out/llm-models.tgz .
fi
cp -r rakazo/runtime offline/rakazo-runtime 2>/dev/null || true
echo "Done. Copy this whole repo folder (with offline/) to the site server, then run scripts/offline-load.sh there."
