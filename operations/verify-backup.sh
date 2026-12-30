#!/usr/bin/env bash
# Restore trusted dashboard pg_dump output in a disposable, socket-only cluster.
set -euo pipefail
umask 077
root=$(cd "$(dirname "$0")/.." && pwd)
bin=${VERIFY_PG_BIN:-/usr/lib/postgresql/18/bin}
archive=${1:-}
if [[ -z $archive ]]; then
  for file in "${BACKUP_DIR:-$root/backups/database}"/dashboard_backup_*.sql.gz; do
    [[ -f $file && ! -L $file && ( -z $archive || $file -nt $archive ) ]] && archive=$file
  done
fi
[[ -s $archive ]] || { echo 'No database backup found' >&2; exit 1; }
work=$(mktemp -d /tmp/dashboard-verify.XXXXXXXX)
cleanup() {
  if [[ -f $work/db/postmaster.pid ]]; then
    "$bin/pg_ctl" -D "$work/db" -m immediate -w stop >/dev/null || return 1
  fi
  rm -r -- "$work"
}
trap cleanup EXIT
trap 'exit 1' INT TERM HUP
unset PGSERVICE PGHOSTADDR PGOPTIONS PGPORT PGDATABASE PGPASSWORD
"$bin/initdb" -D "$work/db" -U postgres -A trust --no-sync --encoding=UTF8 --locale=C.UTF-8 >/dev/null
"$bin/pg_ctl" -D "$work/db" -l "$work/server.log" -o "-F -c listen_addresses='' -k $work -p 5432" -w start >/dev/null
sql=("$bin/psql" -X -q -w -v ON_ERROR_STOP=1 -h "$work" -p 5432 -U postgres -d postgres)
"${sql[@]}" -c 'CREATE ROLE seer_app; CREATE ROLE seer_query;'
# Newer pg_dump clients include a setting unavailable on PostgreSQL 16, which
# VERIFY_PG_BIN can still select. Dropping it is harmless on newer versions.
# Restrict the edit to the prologue so COPY data is always untouched.
if ! gzip -dc -- "$archive" | awk '
    NR <= 20 && /^SET transaction_timeout = 0;$/ { next }
    /^-- PostgreSQL database dump complete$/ { complete = 1 }
    { print }
    END { if (!complete) exit 1 }
  ' |
    "${sql[@]}" >"$work/restore.log" 2>&1; then
  echo 'Backup restore failed' >&2
  exit 1
fi
"${sql[@]}" -c 'SELECT 1 FROM public.users, public.dashboard_layouts, public.metric_samples, public.security_events LIMIT 0;' >/dev/null
echo 'Dashboard backup restore verified'
