#!/usr/bin/env bash
# Saves the database to backups/afw-YYYY-MM-DD.sql.gz and keeps the last 14 days.
# Restore:  gunzip -c backups/afw-2026-12-14.sql.gz | docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" "$POSTGRES_DB"'
set -eo pipefail
cd "$(dirname "$0")/.."
mkdir -p backups
DOCKER=docker; docker info >/dev/null 2>&1 || DOCKER="sudo docker"
$DOCKER compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' | gzip > "backups/afw-$(date +%F).sql.gz"
find backups -name 'afw-*.sql.gz' -mtime +14 -delete
echo "Saved backups/afw-$(date +%F).sql.gz"
