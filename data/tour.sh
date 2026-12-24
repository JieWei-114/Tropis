#!/usr/bin/env bash
# A walk through the data platform (`make data-tour`): sixty made-up days, then
# one visitor followed from a click to a chart. Each stop says what happened and
# where to look at it. Run it as often as you like: on another day the made-up
# days are made anew, up to that day.
#
# Everything it writes belongs to the tenants demo-north, demo-south, demo-west.
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ -t 1 ]]; then bold=$'\e[1m' dim=$'\e[2m' green=$'\e[32m' off=$'\e[0m'; else bold='' dim='' green='' off=''; fi
stop=0
step() { stop=$((stop + 1)) && printf '\n%s%s. %s%s\n' "$bold" "$stop" "$1" "$off"; }
say() { printf '   %s\n' "$@"; }
look() { printf '   %s→ %s%s\n' "$dim" "$1" "$off"; }
ok() { printf '   %s✓%s %s\n' "$green" "$off" "$1"; }

# Trino's own words only when it refuses: it warns about the terminal each time.
ask() {
  local said
  said=$(mktemp)
  if ! docker exec tropis_trino trino --output-format "${2:-TSV}" --execute "$1" 2>"$said"; then
    grep -v WARNING "$said" >&2 || true
    rm -f "$said"
    return 1
  fi
  rm -f "$said"
}
# until_true <seconds> <what> <command…>: waits, or says what it waited for.
until_true() {
  local limit=$1 what=$2 from=$SECONDS
  shift 2
  until "$@" >/dev/null 2>&1; do
    if ((SECONDS - from > limit)); then
      printf '\n   Waited %s s for %s, in vain. Its log: docker compose -f infra/docker/docker-compose.yml --profile "*" logs <service>\n' "$limit" "$what" >&2
      exit 1
    fi
    sleep 1
  done
}
is() { [[ "$(ask "$1")" == "$2" ]]; }
airflow() { docker exec tropis_airflow airflow "$@" 2>/dev/null; }

trap 'printf "\n   Stopped at line %s.\n" "$LINENO" >&2' ERR

step 'The platform is up'
until_true 300 'the tables of the lake' ask 'SELECT 1 FROM lake.bronze.domain_events LIMIT 1'
until_true 180 'Debezium' sh -c 'curl -sf localhost:8083/connectors/outbox/status | grep -q RUNNING'
until_true 180 'Airflow' curl -sf localhost:8088/api/v2/monitor/health
running=$(curl -s localhost:8081/jobs/overview)
for job in TrackingToLakeJob OutboxToLakeJob; do
  if ! grep -qE "\"name\":\"${job}[^}]*\"state\":\"(RUNNING|RESTARTING|CREATED)\"" <<<"$running"; then
    say "Starting $job (the first time it is built, which takes a few minutes)"
    JOB=$job services/flink/submit-job.sh >/dev/null
  fi
done
ok 'Two Flink jobs copy events into the lake, all day'
look 'http://localhost:8081  Flink: the two jobs, and a checkpoint every 10 s'

step 'Sixty days of history'
if is "SELECT count(*) > 0 FROM lake.bronze.tracking_events WHERE tenant_id = 'demo-north' AND received_at > current_timestamp - INTERVAL '1' DAY AND event_id NOT LIKE 'tour-%'" true; then
  ok 'Already there'
else
  # The days end today, so those of an earlier tour would come beside them.
  for table in $(ask "SELECT table_schema || '.' || table_name FROM lake.information_schema.tables
                      WHERE table_name IN ('tracking_events', 'domain_events')"); do
    ask "DELETE FROM lake.$table WHERE tenant_id LIKE 'demo-%'" >/dev/null
  done
  docker exec -i tropis_trino sh -c 'cat > /tmp/history.sql && trino --file /tmp/history.sql' <data/demo/history.sql >/dev/null 2>&1
  ok "$(ask "SELECT count(*) FROM lake.bronze.tracking_events WHERE tenant_id LIKE 'demo-%'") made-up events of three tenants"
fi

step 'Somebody visits the site, and signs up'
id="tour-$(date +%s)"
now=$(($(date +%s) * 1000))
event() {
  printf '{"eventId":"%s-%s","eventName":"%s","anonymousId":"%s","userId":"%s","sessionId":"%s","tenantId":"demo-north","page":"/","props":{},"timestamp":%s,"receivedAt":%s}' \
    "$id" "$1" "$1" "$id" "$2" "$id" "$now" "$now"
}
docker exec tropis_pulsar bin/pulsar-client produce persistent://public/default/tracking-events -s '~~' -p ce_tenantid=demo-north \
  -m "{\"events\":[$(event page.view ''),$(event user.register "$id")]}" >/dev/null 2>&1
# As the backend does it, but marked as sent: there is no such user, and the
# app's own consumers should not look for one.
docker exec tropis_mongodb mongosh --quiet tropis --eval "db.outbox.insertOne({
  aggregateId: '$id', topic: 'user-events', status: 'dispatched', dispatchedAt: new Date(),
  expireAt: new Date(Date.now() + 86400000),
  payload: { userId: '$id', tenantId: 'demo-north', name: 'Ada Example', email: 'ada@example.com' },
  event: { id: '$id', type: 'identity.user.created', tenantId: 'demo-north', time: new Date(), schemaVersion: '1' } })" >/dev/null
sent=$SECONDS
ok 'What the browser saw went to Pulsar; what the database did went to its outbox'
look 'localhost:8083/connectors/outbox/status  Debezium, which reads the outbox from the oplog'

step 'Bronze: both arrive, as they were'
until_true 90 'the click' is "SELECT count(*) FROM lake.bronze.tracking_events WHERE anonymous_id = '$id'" 2
until_true 90 'the new user' is "SELECT count(*) FROM lake.bronze.domain_events WHERE event_id = '$id'" 1
ok "In the lake after $((SECONDS - sent)) s"
say 'What it kept of "Ada Example, ada@example.com":'
ask "SELECT person, data FROM lake.bronze.domain_events WHERE event_id = '$id'" ALIGNED | sed 's/^/   /'
say 'No name, no email: they never enter the lake. "person" is the same in every table,' 'and nobody can turn it back without the key.'
look 'docker exec -it tropis_trino trino --catalog lake --schema bronze'

step 'Silver and gold: Airflow runs the models'
run="tour__$id"
airflow dags trigger lake_models --run-id "$run" >/dev/null
state() { airflow dags list-runs lake_models --output plain | awk -v run="$run" '$2 == run { print $3 }'; }
finished() { [[ "$(state)" =~ ^(success|failed)$ ]]; }
until_true 600 'lake_models' finished
if [[ "$(state)" != success ]]; then
  say 'The run failed. Its log says why:'
  look "http://localhost:8088/dags/lake_models/runs/$run"
  exit 1
fi
ok 'Checked for personal data, made each event count once, tested, built'
look "http://localhost:8088/dags/lake_models/runs/$run  Airflow: the run"

step 'The answer: how many of those who came have signed up?'
ask "SELECT tenant_id AS tenant, sum(visited) AS visited, sum(registered) AS signed_up,
            cast(round(100.0 * sum(registered) / sum(visited)) AS varchar) || ' %' AS share
     FROM lake.gold.signup_funnel WHERE tenant_id LIKE 'demo-%' GROUP BY 1 ORDER BY 1" ALIGNED | sed 's/^/   /'
say 'The same table is in ClickHouse, where the dashboards read it:'
docker exec tropis_clickhouse clickhouse-client -q "SELECT day, visited, registered FROM gold.signup_funnel WHERE tenant_id = 'demo-north' ORDER BY day DESC LIMIT 3 FORMAT PrettyCompact" | sed 's/^/   /'
look 'http://localhost:3200/superset/dashboard/product-overview  Superset: the charts (admin / tropis_dev_password)'

step 'Go back in time'
ask "SELECT date_format(committed_at, '%H:%i:%s') AS time, operation, summary['added-records'] AS rows_added
     FROM lake.silver.\"tracking_events\$snapshots\" ORDER BY committed_at DESC LIMIT 3" ALIGNED | sed 's/^/   /'
say 'Every change of a table is a version you can still ask:' 'SELECT … FROM lake.silver.tracking_events FOR TIMESTAMP AS OF TIMESTAMP '"'2026-01-01 09:00:00 UTC'"

printf '\n%sThat was the whole way.%s What each part is, and when to use it: docs/tech-decisions.md#data-platform-the-lake\n' "$bold" "$off"
say 'Who made which table from what (http://localhost:3300): make up-lineage' 'Is it fresh (Grafana, "Data Platform", http://localhost:3101): make up-obs' 'Stop everything: make down'
