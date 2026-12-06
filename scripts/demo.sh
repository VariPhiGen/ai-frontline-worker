#!/usr/bin/env bash
# Sample enterprise on or off. "on" makes every module that you have not connected yourself use the
# mock-modules service (sample cameras, sirens, ERP, people…); "off" leaves them not connected.
#   ./scripts/demo.sh on | off | status
set -eo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "No .env yet: run ./scripts/setup.sh first."; exit 1; }

get() { grep -E "^$1=" .env | tail -1 | cut -d= -f2- || true; }
set_env() { grep -v -E "^$1=" .env > .env.tmp || true; [ -n "$2" ] && echo "$1=$2" >> .env.tmp; mv .env.tmp .env; }
# Keeps the other profiles (https, llm…) and adds or removes "mocks".
profiles() { echo "$(get COMPOSE_PROFILES)" | tr ',' '\n' | grep -v -E '^(mocks)?$' | { cat; [ "$1" = add ] && echo mocks; } | paste -sd, -; }

case "${1:-status}" in
  on)
    set_env COMPOSE_FILE "docker-compose.yml:docker-compose.demo.yml"
    set_env COMPOSE_PROFILES "$(profiles add)"
    docker compose up -d
    echo "Sample enterprise ON. Modules you have not connected now use the demo." ;;
  off)
    docker compose -f docker-compose.yml -f docker-compose.demo.yml --profile mocks rm -sf mocks >/dev/null 2>&1 || true
    set_env COMPOSE_FILE ""
    set_env COMPOSE_PROFILES "$(profiles remove)"
    docker compose up -d
    echo "Sample enterprise OFF. Only the modules you connect are used." ;;
  status)
    if get COMPOSE_FILE | grep -q demo; then echo "Sample enterprise: on"; else echo "Sample enterprise: off"; fi ;;
  *) echo "usage: $0 on|off|status"; exit 2 ;;
esac
