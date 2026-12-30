#!/usr/bin/env bash
set -euo pipefail
# Provisions the shared read-only role used by the dashboard for app DBs
# for monitoring and SQL widgets on the local PostgreSQL cluster.
# Usage: RO_PASSWORD='...' ./scripts/grant-readers.sh
# Then set the same password in .env: DASHBOARD_READER_PASSWORD
# Requires superuser psql access.
# Credential columns are left out (see grant-reader.sql). Run this again after an
# app adds tables or columns that a widget needs.

: "${RO_PASSWORD:?set RO_PASSWORD}"

run() {
  local db="$1"
  psql -X -v ON_ERROR_STOP=1 "$db" <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='dashboard_reader') THEN
    EXECUTE format('CREATE ROLE dashboard_reader LOGIN PASSWORD %L', '${RO_PASSWORD}');
  ELSE
    EXECUTE format('ALTER ROLE dashboard_reader WITH PASSWORD %L', '${RO_PASSWORD}');
  END IF;
END
\$\$;
GRANT CONNECT ON DATABASE $db TO dashboard_reader;
GRANT USAGE ON SCHEMA public TO dashboard_reader;
SQL
  psql -X -v ON_ERROR_STOP=1 --single-transaction -d "$db" -f "$HERE/grant-reader.sql"
}

HERE="$(cd "$(dirname "$0")" && pwd)"
targets="$(python3 -I "$HERE/dashboard-targets.py" postgres)"
while read -r database; do
  if [[ -n "$database" ]]; then run "$database"; fi
done <<< "$targets"
echo "done"
