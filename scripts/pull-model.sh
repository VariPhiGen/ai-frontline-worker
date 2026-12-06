#!/usr/bin/env bash
# Pulls a local model into the on-prem model server (run once while the server has internet,
# or load it from an offline bundle). Then pick it in Settings → Model → Local model.
#   ./scripts/pull-model.sh            # qwen3:8b (recommended)
#   ./scripts/pull-model.sh qwen2.5:7b llama3.1:8b
set -eo pipefail
cd "$(dirname "$0")/.."
models=("$@"); [ ${#models[@]} -eq 0 ] && models=(qwen3:8b)
docker compose --profile llm up -d llm
for m in "${models[@]}"; do
  echo "Pulling $m …"
  docker compose --profile llm exec -T llm ollama pull "$m"
done
docker compose --profile llm exec -T llm ollama list
echo "Done. In the app: Settings → Model → Local model (Ollama on this server) → pick ${models[0]} → Test → Save."
