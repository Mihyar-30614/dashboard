#!/usr/bin/env bash
# Move the shared PostgreSQL cluster (every app's databases) from 16 to 18.
#
# Usage: sudo scripts/pg18-cutover.sh check|upgrade|rollback|resume
#   check     Preflight only. Changes nothing.
#   upgrade   Stops the database apps, dumps and restores into 18, compares all data,
#             moves point-in-time recovery to 18, then asks before starting the apps.
#             Any failure or "no" before that point returns to 16 by itself.
#   rollback  Return to 16 after the apps have used 18. Writes made on 18 are NOT
#             carried back; they are saved in a dump first.
#   resume    Start the apps and restore the schedules after an interrupted run
#             (power loss, for example). Does not change PostgreSQL.
#
# Run it inside tmux. PostgreSQL 16 data is never deleted by this script.
set -Eeuo pipefail

OLD=16 NEW=18 CLUSTER=main PORT=5432
APPS=(sportly-backend honeydoeh-api dashboard debtmanager-api)
HEALTH=(4003/health 4002/health 4010/health 4006/health 4005/api/health) # the apps above, then Seer
APP_USER=mihyar
APPS_DIR=/mnt/storage/apps
SETUP_PITR=$APPS_DIR/Sportly/backend/scripts/setup-pitr.sh
DEBT_ENV=$APPS_DIR/DebtManager/backend/.env
PITR_CRON=/etc/cron.d/sportly-pgbackrest
STATE=/var/lib/pg18-cutover

say() { printf '\n== %s\n' "$*"; }
die() { echo "ERROR: $*" >&2; exit 1; }
as_pg() { (cd / && sudo -u postgres "$@"); }
sql() { local port=$1 db=$2; shift 2; as_pg psql -X -w -At -v ON_ERROR_STOP=1 -p "$port" -d "$db" "$@"; }
has_cluster() { [ -e "/etc/postgresql/$1/$CLUSTER/postgresql.conf" ]; }
cluster_port() { pg_lsclusters -h | awk -v v="$1" -v c="$CLUSTER" '$1 == v && $2 == c { print $3 }'; }
running() { pg_ctlcluster "$1" "$CLUSTER" status >/dev/null 2>&1; }

NODE_BIN=$(find "/home/$APP_USER/.nvm/versions/node" -mindepth 2 -maxdepth 2 -name bin 2>/dev/null | sort -V | tail -1)
pm2() { (cd / && sudo -u "$APP_USER" env "HOME=/home/$APP_USER" "PM2_HOME=/home/$APP_USER/.pm2" "PATH=$NODE_BIN:$PATH" pm2 "$@"); }

confirm() {
  local answer=
  read -r -p "$1 Type '$2' to continue: " answer || true
  [ "$answer" = "$2" ]
}

# --- schedules and apps -----------------------------------------------------
pause_schedules() {
  say "Pausing scheduled jobs and the PM2 health check"
  # Keep the first saved copy: a second run must not save the paused crontab.
  if [ ! -e "$STATE/crontab.saved" ]; then
    crontab -u "$APP_USER" -l >"$STATE/crontab.tmp"
    mv "$STATE/crontab.tmp" "$STATE/crontab.saved"
  fi
  echo "# Paused by pg18-cutover.sh. Restore: sudo $(readlink -f "$0") resume" | crontab -u "$APP_USER" -
  if [ -e "$PITR_CRON" ]; then mv "$PITR_CRON" "$STATE/pitr-cron.saved"; fi
  local i
  for i in $(seq 1 60); do
    pgrep -f 'operations/cli\.cjs. run|operations/cli\.cjs run|pm2-health-check\.sh|pgbackrest .*backup' >/dev/null || return 0
    [ "$i" -gt 1 ] || echo "Waiting for running jobs to finish"
    sleep 2
  done
  die "Scheduled jobs are still running after two minutes"
}

restore_schedules() {
  if [ -e "$STATE/crontab.saved" ]; then
    crontab -u "$APP_USER" "$STATE/crontab.saved"
    mv "$STATE/crontab.saved" "$STATE/crontab.restored"
  fi
  if [ -e "$STATE/pitr-cron.saved" ]; then
    # setup-pitr.sh may already have written a fresh copy.
    if [ -e "$PITR_CRON" ]; then rm "$STATE/pitr-cron.saved"; else mv "$STATE/pitr-cron.saved" "$PITR_CRON"; fi
  fi
}

stop_apps() {
  say "Stopping database apps"
  pm2 stop "${APPS[@]}" >/dev/null
  systemctl stop seer-api
  local i left=
  for i in $(seq 1 15); do
    left=$(sql "$PORT" postgres -c "select coalesce(datname,'-')||' '||usename||' '||coalesce(client_addr::text,'socket')||' '||application_name
      from pg_stat_activity where backend_type = 'client backend' and pid <> pg_backend_pid()")
    [ -n "$left" ] || return 0
    sleep 1
  done
  echo "$left" >&2
  die "Other clients are still connected"
}

start_apps() {
  say "Starting database apps"
  local bad=0 url i code
  pm2 start "${APPS[@]}" >/dev/null || bad=1
  systemctl start seer-api || bad=1
  for url in "${HEALTH[@]}"; do
    code=000
    for i in $(seq 1 45); do
      code=$(curl -s -m 4 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$url" || true)
      [ "$code" != 200 ] || break
      sleep 1
    done
    echo "$url: $code"
    [ "$code" = 200 ] || bad=1
  done
  return "$bad"
}

# --- comparison -------------------------------------------------------------
# Every row, sequence, privilege and object count, in a form both versions print alike.
fingerprint() {
  local port=$1 db databases
  sql "$port" postgres <<'SQL'
select 'role', rolname, rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolcanlogin, rolreplication, rolbypassrls,
       rolconnlimit, rolvaliduntil, md5(coalesce(rolpassword, '')) from pg_authid where rolname !~ '^pg_' order by 2;
select 'member', r.rolname, m.rolname from pg_auth_members a join pg_roles r on r.oid = a.roleid
  join pg_roles m on m.oid = a.member order by 2, 3;
select 'setting', coalesce(d.datname, '*'), coalesce(r.rolname, '*'), s.setconfig from pg_db_role_setting s
  left join pg_database d on d.oid = s.setdatabase left join pg_roles r on r.oid = s.setrole order by 2, 3;
select 'database', datname, pg_get_userbyid(datdba), pg_encoding_to_char(encoding), datcollate, datctype from pg_database order by 2;
select 'database acl', d.datname, case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end, a.privilege_type, a.is_grantable
  from pg_database d, aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a order by 2, 3, 4;
SQL
  databases=$(sql "$port" postgres -c "select datname from pg_database where datallowconn order by 1")
  while IFS= read -r db; do
    echo "## $db"
    as_pg env PGOPTIONS='-c TimeZone=UTC -c default_transaction_read_only=on' \
      psql -X -w -At -v ON_ERROR_STOP=1 -p "$port" -d "$db" <<'SQL'
select 'table', schemaname, relname, (xpath('/row/c/text()', x))[1], (xpath('/row/h/text()', x))[1]
  from (select schemaname, relname, query_to_xml(format(
    'select count(*) c, md5(coalesce(string_agg(md5(t::text), '''' order by md5(t::text)), '''')) h from %I.%I t',
    schemaname, relname), false, true, '') x from pg_stat_user_tables) q order by 2, 3;
select 'sequence', schemaname, sequencename, coalesce(last_value::text, 'null') from pg_sequences order by 2, 3;
select 'extension', extname from pg_extension order by 2;
select 'relations', relkind, count(*) from pg_class where relnamespace::regnamespace::text !~ '^pg_|^information_schema' group by 2 order by 2;
select 'constraints', contype, count(*) from pg_constraint where contype <> 'n'
  and connamespace::regnamespace::text !~ '^pg_|^information_schema' group by 2 order by 2;
select 'triggers', count(*) from pg_trigger where not tgisinternal;
select 'policies', count(*) from pg_policy;
select 'invalid indexes', count(*) from pg_index where not indisvalid;
select 'relation acl', c.oid::regclass::text, case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end, a.privilege_type
  from pg_class c, aclexplode(c.relacl) a where a.grantee <> c.relowner and a.privilege_type <> 'MAINTAIN'
  and c.relnamespace::regnamespace::text !~ '^pg_|^information_schema' order by 2, 3, 4;
select 'schema acl', n.nspname, case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end, a.privilege_type
  from pg_namespace n, aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) a where n.nspname !~ '^pg_|^information_schema' order by 2, 3, 4;
SQL
  done <<<"$databases"
}

# --- moving between versions ------------------------------------------------
set_start() { # version, auto|manual
  printf '%s\n' "$2" >"/etc/postgresql/$1/$CLUSTER/start.conf"
  systemctl daemon-reload
}

point_debtmanager_at() { # version
  if grep -q '^PG_DUMP_BIN=/usr/lib/postgresql/' "$DEBT_ENV"; then
    sed -i "s#^PG_DUMP_BIN=/usr/lib/postgresql/[0-9]*/#PG_DUMP_BIN=/usr/lib/postgresql/$1/#" "$DEBT_ENV"
  fi
}

# Put 16 back on the main port with its normal configuration.
return_to_old() {
  local spare
  say "Returning to PostgreSQL $OLD"
  if has_cluster "$NEW"; then
    if running "$NEW"; then pg_ctlcluster "$NEW" "$CLUSTER" stop; fi
    if [ "$(cluster_port "$NEW")" = "$PORT" ]; then
      spare=$(cluster_port "$OLD")
      pg_conftool "$NEW" "$CLUSTER" set port "$spare"
    fi
    set_start "$NEW" manual
  fi
  # A failed upgrade can leave 16 running with restricted access: restart it.
  if running "$OLD"; then pg_ctlcluster "$OLD" "$CLUSTER" stop; fi
  pg_conftool "$OLD" "$CLUSTER" set port "$PORT"
  set_start "$OLD" auto
  systemctl start "postgresql@$OLD-$CLUSTER"
  [ "$(sql "$PORT" postgres -c 'show server_version_num' | cut -c1-2)" = "$OLD" ]
  point_debtmanager_at "$OLD"
  if ! grep -q "^pg1-path=/var/lib/postgresql/$OLD/" /etc/pgbackrest/pgbackrest.conf; then
    # A backup problem must not keep the apps offline.
    PG_VERSION=$OLD bash "$SETUP_PITR" <<<y \
      || echo "WARNING: point-in-time recovery is NOT working. Fix it, then: sudo $SETUP_PITR" >&2
  fi
}

STAGE=idle
on_exit() {
  local rc=$?
  trap - EXIT
  trap '' INT TERM
  case $STAGE in
    idle)
      exec >&- 2>&- # let the log finish before the shell prompt returns
      wait "$TEE" || true
      exit "$rc" ;;
    paused) # PostgreSQL has not been touched.
      echo "Stopped before the upgrade. PostgreSQL $OLD was not changed." >&2 ;;
    upgrading) # The apps have never written to 18, so nothing is lost.
      # Not inside "if": that would switch off set -e in the function.
      set +e
      (set -e; return_to_old)
      rc=$?
      if [ "$rc" -eq 0 ]; then
        if has_cluster "$NEW"; then pg_dropcluster --stop "$NEW" "$CLUSTER" || true; fi
        echo "Back on PostgreSQL $OLD with no data lost." >&2
      else
        echo "Automatic return to $OLD FAILED. Apps and schedules stay stopped. Log: $LOG" >&2
        exit 1
      fi ;;
    live)
      echo "The apps are already using $NEW, so nothing was undone. See $LOG, or run: rollback" >&2
      restore_schedules
      exit 1 ;;
    rollback)
      echo "Rollback did not finish. Apps and schedules stay stopped. Log: $LOG" >&2
      exit 1 ;;
  esac
  (start_apps) || echo "Some apps are unhealthy. Check: pm2 list" >&2
  restore_schedules
  exit 1
}

begin() {
  umask 077
  trap '' HUP # losing the terminal must not stop work halfway
  LOG=$STATE/$1-$(date +%Y%m%d-%H%M%S).log
  exec > >(tee -a "$LOG") 2>&1
  TEE=$!
  trap on_exit EXIT
  trap 'exit 130' INT TERM
}

# --- commands ---------------------------------------------------------------
preflight() {
  local missing size free
  local url
  say "Preflight"
  [ "$(cluster_port "$NEW")" != "$PORT" ] || die "PostgreSQL $NEW is already live on port $PORT. Nothing to do."
  has_cluster "$OLD" || die "Cluster $OLD/$CLUSTER not found"
  ! has_cluster "$NEW" || die "Cluster $NEW/$CLUSTER already exists. If it is a leftover, inspect it, then: pg_dropcluster --stop $NEW $CLUSTER"
  [ "$(cluster_port "$OLD")" = "$PORT" ] || die "$OLD/$CLUSTER is not on port $PORT"
  [ -e "/usr/share/postgresql/$NEW/extension/vector.control" ] || die "Install postgresql-$NEW-pgvector"
  # Headers for building extensions are not needed to run the databases.
  missing=$(pg_upgradecluster --check -v "$NEW" "$OLD" "$CLUSTER" 2>&1 | awk '/ is missing$/ && !/^postgresql-server-dev-/' || true)
  [ -z "$missing" ] || die "$missing"
  [ -n "$NODE_BIN" ] || die "PM2 not found for $APP_USER"
  pm2 describe "${APPS[0]}" >/dev/null || die "Cannot reach PM2 as $APP_USER"
  grep -q stanza-upgrade "$SETUP_PITR" || die "$SETUP_PITR does not support upgrades"
  [ -e "$DEBT_ENV" ] || die "$DEBT_ENV not found"
  size=$(sql "$PORT" postgres -c 'select sum(pg_database_size(oid))/1048576 from pg_database' | cut -d. -f1)
  free=$(df -Pm /var/lib/postgresql | awk 'NR == 2 { print $4 }')
  [ "$free" -gt $((size * 4 + 2048)) ] || die "Only ${free} MB free for ${size} MB of data"
  for url in "${HEALTH[@]}"; do
    curl -sf -m 4 -o /dev/null "http://127.0.0.1:$url" || die "$url is already unhealthy"
  done
  as_pg pgbackrest --stanza=main check >/dev/null || die "pgBackRest check failed on $OLD"
  echo "Data ${size} MB, free ${free} MB, WAL archiving healthy. Ready."
}

upgrade() {
  local started=$SECONDS
  preflight
  confirm "All apps go offline for several minutes." upgrade || die "Cancelled"

  STAGE=paused
  pause_schedules
  stop_apps

  say "Taking a final pgBackRest backup and SQL dump of $OLD"
  as_pg pgbackrest --stanza=main --type=incr backup
  as_pg "/usr/lib/postgresql/$NEW/bin/pg_dumpall" -w -p "$PORT" | gzip >"$STATE/pg$OLD-final.sql.gz"
  gzip -dc "$STATE/pg$OLD-final.sql.gz" | tail -5 | grep -q 'PostgreSQL database cluster dump complete' || die "SQL dump is incomplete"

  say "Recording the contents of $OLD"
  fingerprint "$PORT" >"$STATE/before.txt"
  # pg_dumpall skips grants on the databases that initdb creates.
  sql "$PORT" postgres >"$STATE/grants.sql" -c "select format('GRANT %s ON DATABASE %I TO %s%s;', a.privilege_type, d.datname,
      case when a.grantee = 0 then 'PUBLIC' else quote_ident(pg_get_userbyid(a.grantee)) end,
      case when a.is_grantable then ' WITH GRANT OPTION' else '' end)
    from pg_database d, aclexplode(d.datacl) a where d.datname in ('postgres', 'template1')"

  STAGE=upgrading
  say "Upgrading to $NEW"
  # --force-packages: preflight has already checked what matters.
  (cd / && pg_upgradecluster --force-packages --method=dump -v "$NEW" "$OLD" "$CLUSTER") >"$STATE/pg_upgradecluster.log" 2>&1 \
    || { tail -30 "$STATE/pg_upgradecluster.log"; die "pg_upgradecluster failed"; }

  say "Comparing $NEW with $OLD"
  [ "$(cluster_port "$NEW")" = "$PORT" ] || die "$NEW is not on port $PORT"
  [ "$(sql "$PORT" postgres -c 'show server_version_num' | cut -c1-2)" = "$NEW" ] || die "Port $PORT is not serving $NEW"
  [ "$(sql "$PORT" postgres -c 'show data_checksums')" = on ] || die "Data checksums are off"
  sql "$PORT" postgres -q <"$STATE/grants.sql"
  fingerprint "$PORT" >"$STATE/after.txt"
  diff "$STATE/before.txt" "$STATE/after.txt" || die "Contents differ"
  echo "Identical: $(grep -c '^table' "$STATE/after.txt") tables in $(grep -c '^##' "$STATE/after.txt") databases"
  as_pg "/usr/lib/postgresql/$NEW/bin/vacuumdb" -w -p "$PORT" --all --analyze-only -q

  say "Moving point-in-time recovery to $NEW"
  PG_VERSION=$NEW bash "$SETUP_PITR" <<<y
  point_debtmanager_at "$NEW"

  say "Ready to go live after $(((SECONDS - started) / 60)) min"
  echo "Until now, going back loses nothing. Once the apps start, going back loses new writes."
  confirm "Start the apps on PostgreSQL $NEW?" live || die "Not going live"

  STAGE=live
  start_apps || die "Some apps are unhealthy on $NEW"
  restore_schedules
  STAGE=idle
  say "Done. All apps run on PostgreSQL $NEW"
  echo "PostgreSQL $OLD is stopped and kept. Files, including a full SQL dump: $STATE"
}

rollback() {
  has_cluster "$OLD" && has_cluster "$NEW" || die "Both clusters are needed to roll back"
  [ "$(cluster_port "$NEW")" = "$PORT" ] || die "$NEW is not the live cluster"
  echo "This returns every app to the PostgreSQL $OLD data from the time of the upgrade."
  echo "Everything written since then disappears from the apps. It is saved in a dump first."
  confirm "Roll back?" "lose new writes" || die "Cancelled"
  STAGE=rollback
  pause_schedules
  stop_apps
  as_pg "/usr/lib/postgresql/$NEW/bin/pg_dumpall" -w -p "$PORT" | gzip >"$STATE/pg$NEW-before-rollback-$(date +%Y%m%d-%H%M%S).sql.gz"
  return_to_old
  start_apps || echo "Some apps are unhealthy. Check: pm2 list" >&2
  restore_schedules
  STAGE=idle
  say "Done. All apps run on PostgreSQL $OLD"
  echo "The $NEW cluster is stopped and kept. Before trying again: pg_dropcluster $NEW $CLUSTER"
}

[ "$(id -u)" -eq 0 ] || die "Run with sudo"
case ${1:-} in
  upgrade | rollback | resume)
    # -o keeps the lock out of child processes: PM2 or PostgreSQL would hold it forever.
    if [ "${PG18_CUTOVER_LOCKED:-}" != 1 ]; then
      install -d -m 0700 "$STATE"
      PG18_CUTOVER_LOCKED=1 exec flock -n -o -E 75 "$STATE/lock" bash "$(readlink -f "$0")" "$@"
    fi ;;
esac
case ${1:-} in
  check) preflight ;;
  upgrade | rollback) begin "$1"; "$1" ;;
  resume) begin resume; start_apps || echo "Some apps are unhealthy. Check: pm2 list" >&2; restore_schedules ;;
  *) sed -n '2,/^set /p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 2 ;;
esac
