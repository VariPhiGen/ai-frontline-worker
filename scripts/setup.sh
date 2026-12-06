#!/usr/bin/env bash
# Creates .env from .env.example with random secrets.
# If .env already exists, it is kept and only settings it is missing are added (safe to re-run after an update).
set -eo pipefail
cd "$(dirname "$0")/.."
rand() { openssl rand -hex "${1:-24}"; }

fresh=0
if [ ! -f .env ]; then cp .env.example .env; fresh=1; fi

# Add any setting from .env.example that .env does not have yet.
added=()
while IFS= read -r line; do
  [[ "$line" =~ ^([A-Z0-9_]+)= ]] || continue
  key="${BASH_REMATCH[1]}"
  if ! grep -q "^${key}=" .env; then echo "$line" >> .env; added+=("$key"); fi
done < .env.example

# Fill secrets that are empty or still the example value.
setval() { # key value
  local k="$1" v="$2"
  if grep -q "^${k}=" .env; then sed -i.bak "s|^${k}=.*|${k}=${v}|" .env; else echo "${k}=${v}" >> .env; fi
}
need() { # key → true if empty or an example value
  local cur; cur="$(grep "^$1=" .env | head -1 | cut -d= -f2-)"
  [ -z "$cur" ] || [[ "$cur" == change-me* ]] || [[ "$cur" == *change-me* ]]
}
[ $fresh = 1 ] && setval POSTGRES_PASSWORD "$(rand 16)"
need EVENT_LOG_TOKEN && setval EVENT_LOG_TOKEN "$(rand)"
need API_KEYS && setval API_KEYS "partner:$(rand):write,screen:$(rand):read"
need SETTINGS_KEY && setval SETTINGS_KEY "$(rand 32)"
need SESSION_SECRET && setval SESSION_SECRET "$(rand 32)"
need WEBHOOK_SECRET && setval WEBHOOK_SECRET "$(rand)"
need SANDBOX_TOKEN && setval SANDBOX_TOKEN "$(rand)"
if need ADMIN_PASSWORD; then ADMIN_PW="$(rand 8)"; setval ADMIN_PASSWORD "$ADMIN_PW"; fi
# Old settings from before the worker engine: no longer used.
sed -i.bak -E '/^(RAKAZO_API_URL|RAKAZO_API_KEY|MOCK_ALERT_TARGET|MOCK_SUMI_CALLBACK_URL|BRAIN_WEBHOOK_URL|BRAIN_WEBHOOK_SECRET|FOLLOWUP_WEBHOOK_URL|FOLLOWUP_WEBHOOK_SECRET)=/d' .env
rm -f .env.bak

if [ $fresh = 1 ]; then echo "Created .env."; else echo "Updated .env${added:+ (added: ${added[*]})}."; fi
echo
echo "Sign in to the app as: $(grep '^ADMIN_USERNAME=' .env | cut -d= -f2)"
[ -n "${ADMIN_PW:-}" ] && echo "Password: ${ADMIN_PW}   (change it in Settings → Users)"
echo "Then open Settings → Model and add your Claude (or other) API key."
