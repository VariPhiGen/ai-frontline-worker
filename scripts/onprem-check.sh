#!/usr/bin/env bash
# Validates that the stack runs fully on-premise.
#   ./scripts/onprem-check.sh            check the running stack from inside its network
#   ./scripts/onprem-check.sh --airgap   restart it on a network with NO internet route, then check
# Also scans .env for settings that would reach the internet.
set -uo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "No .env — run scripts/setup.sh first"; exit 1; }
set -a; . ./.env; set +a
DC="docker compose"
AIRGAP=0; [ "${1:-}" = "--airgap" ] && AIRGAP=1 && DC="docker compose -f docker-compose.yml -f docker-compose.airgap.yml"

echo "== Settings in .env that point outside the site =="
bad=0
for v in VMS_URL HOME_ASSISTANT_URL TELEMETRY_URL ERP_URL PEOPLE_URL SUMI_URL TRAINING_URL OPENAI_BASE_URL EVENT_LOG_PUBLIC_URL BRAIN_PUBLIC_URL CHAT_PUBLIC_URL; do
  val="${!v:-}"; [ -z "$val" ] && continue
  host=$(echo "$val" | sed -E 's#^[a-z]+://([^/:]+).*#\1#')
  if echo "$host" | grep -qE '^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|host\.docker\.internal$|[a-z0-9-]+$|.*\.(local|lan|internal|corp|home\.arpa)$)'; then
    echo "  ok    $v → $host"
  else
    echo "  CHECK $v → $host (public name: make sure it resolves to a server on site)"; bad=1
  fi
done
[ -n "${ANTHROPIC_API_KEY:-}" ] && echo "  CHECK ANTHROPIC_API_KEY is set: Claude runs in the cloud. For no internet, use Settings → Model → Local model (profile llm)" && bad=1
echo "  note  the model chosen in Settings → Model must also be local for a site with no internet"
[ "${CADDY_TLS:-internal}" != "internal" ] && echo "  CHECK CADDY_TLS=${CADDY_TLS} (Let's Encrypt needs internet; use 'internal' or your own certificate)" && bad=1
[ $bad = 0 ] && echo "  all local"

if [ $AIRGAP = 1 ]; then
  echo "== Restarting on an internal-only network (no internet route) =="
  docker compose down >/dev/null 2>&1
  $DC up -d --no-build --pull never || exit 1
  sleep 10
fi

echo "== Smoke test from inside the stack =="
$DC run --rm --no-deps -T \
  -e KEY="${EVENT_LOG_TOKEN}" -e EXPECT_NO_INTERNET=$AIRGAP \
  -v "$PWD/scripts:/checks:ro" --entrypoint node event-log /checks/onprem-smoke.mjs
rc=$?

if [ $AIRGAP = 1 ]; then
  echo "== Back to the normal network =="
  $DC down >/dev/null 2>&1; docker compose up -d --no-build --pull never >/dev/null 2>&1
fi
exit $rc
