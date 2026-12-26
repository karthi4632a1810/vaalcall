#!/usr/bin/env bash
# Nightly backup: Postgres dump + Redis RDB snapshot. Usage: ./scripts/backup.sh [/path/to/backups]
set -euo pipefail
DIR="${1:-./backups}"
mkdir -p "$DIR"
STAMP="$(date +%F-%H%M)"
COMPOSE="${COMPOSE_FILE:-docker compose -f src/production/docker-compose.yml}"

$COMPOSE exec -T postgres pg_dump -U "${POSTGRES_USER:-vaal}" "${POSTGRES_DB:-vaalcall}" | gzip > "$DIR/postgres-$STAMP.sql.gz"
$COMPOSE exec -T redis redis-cli BGSAVE >/dev/null || true
echo "Wrote $DIR/postgres-$STAMP.sql.gz"
echo "Redis RDB is in the redisdata volume (appendonly). Copy volumes snapshots on your backup schedule."
echo "Restore: gunzip -c $DIR/postgres-$STAMP.sql.gz | $COMPOSE exec -T postgres psql -U vaal vaalcall"
