#!/bin/sh
# The restore drill: is the latest off-site backup one that can be restored?
# Each step runs in the image that holds its tools (restore-drill.yaml), starts
# an empty database of its own, restores into it and looks at what came back:
#
#   restore-drill.sh fetch        the latest dumps, from the bucket
#   restore-drill.sh mongodb | postgres | clickhouse
#   restore-drill.sh avatars      the uploaded pictures, against their checksums
#   restore-drill.sh report       the result, as metrics; fails if a step did
#
# A store that fails is written down in $DIR/results and its step ends well, so
# that the others are still tried and the result still reaches Prometheus; a
# backup that cannot be fetched leaves no STAMP, which no step takes for a pass.
set -eu

DIR=${DRILL_DIR:-/drill}
RESULTS=$DIR/results
STEP=${1:?fetch, mongodb, postgres, clickhouse, avatars or report}

log() { echo "$STEP: $*"; }
fail() {
  log "$*" >&2
  exit 1
}

# Tries a command once a second until it works, for two minutes.
wait_for() {
  tries=0
  until "$@" >/dev/null 2>&1; do
    tries=$((tries + 1))
    [ "$tries" -lt 120 ] || fail "not up after two minutes: $*"
    sleep 1
  done
}

# The latest night whose dumps are all there: the backup copies them last, when
# each store's own step has passed.
fetch() {
  s3() { aws ${BACKUP_S3_ENDPOINT:+--endpoint-url "$BACKUP_S3_ENDPOINT"} "$@"; }
  # shellcheck disable=SC2016 # JMESPath's backticks
  if ! prefix=$(s3 s3api list-objects-v2 --bucket "$BACKUP_S3_BUCKET" --prefix dumps/ \
    --delimiter / --query 'sort(CommonPrefixes[].Prefix || `[]`)[-1]' --output text); then
    log "the bucket did not answer" >&2
    return
  fi
  case $prefix in
    dumps/*/) ;;
    *)
      log "no backup in the bucket" >&2
      return
      ;;
  esac
  s3 s3 cp --recursive --only-show-errors "s3://$BACKUP_S3_BUCKET/$prefix" "$DIR/dumps/" || {
    log "the dumps could not be copied" >&2
    return
  }
  stamp=${prefix#dumps/}
  echo "${stamp%/}" >"$DIR/STAMP"
  log "backup ${stamp%/}"
}

restore_mongodb() {
  mkdir -p "$DIR/mongodb"
  mongod --dbpath "$DIR/mongodb" --bind_ip 127.0.0.1 --unixSocketPrefix "$DIR/mongodb" \
    --wiredTigerCacheSizeGB 0.5 >"$DIR/mongodb.log" &
  server=$!
  wait_for mongosh --quiet --eval 'db.runCommand({ ping: 1 })'
  mongorestore --archive --gzip --stopOnError <"$DIR/dumps/mongodb.archive.gz"
  # Every collection reads back whole, and the ones without which there is no
  # product are not empty.
  # shellcheck disable=SC2016 # JavaScript, not the shell's
  rows=$(mongosh --quiet --eval '
    const names = db.adminCommand({ listDatabases: 1 }).databases
      .map((d) => d.name).filter((n) => !["admin", "config", "local"].includes(n));
    let rows = 0;
    const count = {};
    for (const name of names) {
      const store = db.getSiblingDB(name);
      for (const { name: c } of store.getCollectionInfos({ type: "collection" })) {
        if (!store.getCollection(c).validate({ full: true }).valid) throw new Error(`${name}.${c} is damaged`);
        count[c] = store.getCollection(c).countDocuments();
        rows += count[c];
      }
    }
    for (const c of ["users", "tenants", "schema_migrations"]) if (!count[c]) throw new Error(`no ${c}`);
    print(rows);')
  echo "$rows" >"$DIR/rows"
}

restore_postgres() {
  if [ ! -f "$DIR/dumps/postgres.dump" ]; then
    log "no dump: the relational store is off"
    exit 0
  fi
  export PGDATA="$DIR/postgres" PGHOST="$DIR" PGUSER=postgres PGDATABASE=postgres
  initdb --auth=trust --username=postgres >/dev/null
  postgres -c listen_addresses= -c "unix_socket_directories=$DIR" >"$DIR/postgres.log" 2>&1 &
  server=$!
  wait_for pg_isready
  # A dump holds what was granted to a role and not the role.
  roles=$(pg_restore -f - "$DIR/dumps/postgres.dump" |
    sed -nE 's/^GRANT .* TO "?([a-zA-Z0-9_]+)"?( WITH GRANT OPTION)?;$/\1/p; s/^CREATE POLICY .* TO ([a-zA-Z0-9_]+) .*/\1/p' |
    sort -u | grep -vixE 'public|postgres' || true)
  for role in $roles; do psql -qc "CREATE ROLE \"$role\""; done
  pg_restore --exit-on-error --no-owner -d postgres "$DIR/dumps/postgres.dump"
  # Reads every row of every table; the fence between tenants came back too.
  rows=$(psql -qtA -v ON_ERROR_STOP=1 -c "
    SELECT coalesce(sum((xpath('/row/c/text()', query_to_xml(
      format('SELECT count(*) AS c FROM %I.%I', schemaname, tablename), true, true, '')))[1]::text::bigint), 0)
    FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')")
  open=$(psql -qtA -v ON_ERROR_STOP=1 -c "
    SELECT count(*) FROM information_schema.columns c
    JOIN pg_class t ON t.relname = c.table_name AND t.relnamespace = c.table_schema::regnamespace
    WHERE c.column_name = 'tenant_id' AND t.relkind = 'r'
      AND NOT (t.relrowsecurity AND EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = t.oid))")
  [ "$open" = 0 ] || fail "$open tables with a tenant_id have no row policy"
  [ "$rows" -gt 0 ] || fail "every table is empty"
  echo "$rows" >"$DIR/rows"
}

restore_clickhouse() {
  if [ "${OLAP_ADAPTER:-}" != clickhouse ]; then
    log "OLAP_ADAPTER is not clickhouse: off"
    exit 0
  fi
  # The backend's account: clickhouse-client would sign in with it.
  unset CLICKHOUSE_USER CLICKHOUSE_PASSWORD CLICKHOUSE_HOST
  mkdir -p "$DIR/clickhouse"
  # The bucket as the named collection the backup was written through.
  cat >"$DIR/clickhouse.xml" <<'XML'
<clickhouse>
  <logger><level>warning</level><console>1</console></logger>
  <listen_host>127.0.0.1</listen_host>
  <http_port>8123</http_port>
  <tcp_port>9000</tcp_port>
  <mark_cache_size>268435456</mark_cache_size>
  <max_server_memory_usage_to_ram_ratio>0.8</max_server_memory_usage_to_ram_ratio>
  <path from_env="CH_PATH"/>
  <user_directories><users_xml><path from_env="CH_CONFIG"/></users_xml></user_directories>
  <users><default><password/><profile>default</profile><quota>default</quota></default></users>
  <profiles><default/></profiles>
  <quotas><default/></quotas>
  <named_collections>
    <tropis_backups>
      <url from_env="CH_BUCKET_URL"/>
      <access_key_id from_env="AWS_ACCESS_KEY_ID"/>
      <secret_access_key from_env="AWS_SECRET_ACCESS_KEY"/>
    </tropis_backups>
  </named_collections>
</clickhouse>
XML
  CH_PATH="$DIR/clickhouse/" CH_CONFIG="$DIR/clickhouse.xml" \
    CH_BUCKET_URL="${BACKUP_S3_ENDPOINT:-https://s3.$AWS_DEFAULT_REGION.amazonaws.com}/$BACKUP_S3_BUCKET/" \
    clickhouse-server --config-file="$DIR/clickhouse.xml" >"$DIR/clickhouse.log" 2>&1 &
  server=$!
  wait_for clickhouse-client -q 'SELECT 1'
  clickhouse-client -q "RESTORE DATABASE $CLICKHOUSE_DATABASE FROM S3(tropis_backups, 'clickhouse/$(cat "$DIR/STAMP")')" >/dev/null
  # The checksums of every part, and the tables without which there is no trail.
  for table in $(clickhouse-client -q "SELECT name FROM system.tables WHERE database = '$CLICKHOUSE_DATABASE' AND engine LIKE '%MergeTree'"); do
    [ "$(clickhouse-client -q "CHECK TABLE $CLICKHOUSE_DATABASE.$table SETTINGS check_query_single_value_result = 1")" = 1 ] ||
      fail "$table is damaged"
  done
  for table in audit_log_v2 analytics_events_v2 user_behavior_v2 schema_migrations; do
    clickhouse-client -q "SELECT count() FROM $CLICKHOUSE_DATABASE.$table" >/dev/null
  done
  clickhouse-client -q "SELECT sum(total_rows) FROM system.tables WHERE database = '$CLICKHOUSE_DATABASE'" >"$DIR/rows"
}

restore_avatars() {
  case "${OBJECTS_ADAPTER:-}" in
    s3 | minio) ;;
    *)
      log "OBJECTS_ADAPTER is not s3: off"
      exit 0
      ;;
  esac
  [ -f "$DIR/dumps/objects.sha256" ] || fail "the backup has no pictures"
  rows=$(wc -l <"$DIR/dumps/objects.sha256")
  # None yet is no fault, and sha256sum refuses an empty list.
  if [ "$rows" -gt 0 ]; then
    (cd "$DIR/dumps/objects" && sha256sum --check --quiet ../objects.sha256)
  fi
  echo "$rows" >"$DIR/rows"
}

# In a backup older than this the last nights are missing, whether or not it
# can be restored.
MAX_AGE=172800

report() {
  now=$(date +%s)
  passed=0
  stamp=
  backup=0
  if [ -f "$DIR/STAMP" ]; then
    stamp=$(cat "$DIR/STAMP")
    backup=$(date -u -D '%Y%m%dT%H%M%SZ' -d "$stamp" +%s)
    passed=1
  fi
  {
    echo '# TYPE tropis_restore_drill_store_success gauge'
    echo '# TYPE tropis_restore_drill_store_rows gauge'
    echo '# TYPE tropis_restore_drill_store_duration_seconds gauge'
    for result in "$RESULTS"/*; do
      [ -f "$result" ] || continue
      read -r success rows seconds <"$result"
      store=$(basename "$result")
      echo "tropis_restore_drill_store_success{store=\"$store\"} $success"
      echo "tropis_restore_drill_store_rows{store=\"$store\"} $rows"
      echo "tropis_restore_drill_store_duration_seconds{store=\"$store\"} $seconds"
      [ "$success" = 1 ] || passed=0
    done
    [ $((now - backup)) -le $MAX_AGE ] || passed=0
    echo '# TYPE tropis_restore_drill_success gauge'
    echo "tropis_restore_drill_success $passed"
    echo '# TYPE tropis_restore_drill_finished_timestamp_seconds gauge'
    echo "tropis_restore_drill_finished_timestamp_seconds $now"
    echo '# TYPE tropis_restore_drill_backup_timestamp_seconds gauge'
    echo "tropis_restore_drill_backup_timestamp_seconds $backup"
  } >"$DIR/metrics"
  # Shown too: this log is there when the Pushgateway is not.
  grep -v '^#' "$DIR/metrics"
  curl -fsS --max-time 30 -X PUT --data-binary "@$DIR/metrics" \
    "$PUSHGATEWAY_URL/metrics/job/restore-drill/namespace/$POD_NAMESPACE" ||
    log "the metrics were not taken" >&2
  [ "$passed" = 1 ] || fail "not passed, backup ${stamp:-none}"
  log "passed, backup $stamp"
}

mkdir -p "$RESULTS"
case $STEP in
  fetch) fetch ;;
  report) report ;;
  run-*)
    trap 'kill "${server:-}" 2>/dev/null && wait' EXIT
    "restore_${STEP#run-}"
    ;;
  mongodb | postgres | clickhouse | avatars)
    begun=$(date +%s)
    # A shell of its own, so that whatever ends it is caught here.
    if [ ! -f "$DIR/STAMP" ]; then
      log "nothing was fetched"
    elif ! sh "$0" "run-$STEP"; then
      tail -n 20 "$DIR/$STEP.log" >&2 || true
      echo "0 0 $(($(date +%s) - begun))" >"$RESULTS/$STEP"
    elif [ -f "$DIR/rows" ]; then # none for a store that is off
      echo "1 $(cat "$DIR/rows") $(($(date +%s) - begun))" >"$RESULTS/$STEP"
      log "restored, $(cat "$DIR/rows") rows"
    fi
    rm -rf "$DIR/rows" "${DIR:?}/$STEP" # room for the next store
    ;;
  *) fail "unknown step" ;;
esac
