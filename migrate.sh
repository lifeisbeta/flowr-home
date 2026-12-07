#!/usr/bin/env bash
# Manual DB migration helper (CI never migrates).
#   ./migrate.sh                                  # apply database/install.sql (first-time setup)
#   ./migrate.sh migrations/2026-xx-xx-thing.sql  # apply one migration
# Credentials come from .env (local) or exported DB_* vars. On prod, run it over SSH on the server.
set -euo pipefail
cd "$(dirname "$0")"
if [ -f .env ]; then set -a; . ./.env; set +a; fi
: "${DB_HOST:?No DB_HOST}"; : "${DB_NAME:?}"; : "${DB_USER:?}"; : "${DB_PASS:?}"
run() { echo "-> applying $1"; mysql -h "$DB_HOST" -P "${DB_PORT:-3306}" -u "$DB_USER" -p"$DB_PASS" "$DB_NAME" < "$1"; }
case "${1:-all}" in
  all) run database/install.sql ;;
  *)   run "$1" ;;
esac
echo done
