#!/bin/bash
# Two tenants on one Superset, started as in production: each reads its own rows
# of the shipped tables, whatever it asks the API for. Needs docker and jq.
#   data/superset/tenants.test.sh <image>     (CI, Data job, right after the build)
set -euo pipefail
cd "$(dirname "$0")"

IMAGE=${1:?the image to test}
P=${TEST_PREFIX:-tropis}-superset-test
cleanup() {
  docker rm -fv "$P" "$P-ch" >/dev/null 2>&1 || true
  docker network rm "$P" >/dev/null 2>&1 || true
}
trap cleanup EXIT
cleanup
docker network create "$P" >/dev/null

docker run -d --name "$P-ch" --network "$P" -e CLICKHOUSE_PASSWORD=ch clickhouse/clickhouse-server:24 >/dev/null
docker run -d --name "$P" --network "$P" -e SUPERSET_SECRET_KEY=for-this-test-only -e SUPERSET_ADMIN=admin \
  -e SUPERSET_ADMIN_PASSWORD=admin -e SUPERSET_TENANTS=acme,globex \
  -e SUPERSET_CLICKHOUSE_URI="clickhousedb://default:ch@$P-ch:8123/gold" "$IMAGE" >/dev/null

ch() { docker exec -i "$P-ch" clickhouse-client --password ch --multiquery; }
for _ in $(seq 60); do ch <<<'SELECT 1' >/dev/null 2>&1 && break; sleep 1; done
ch <<'SQL'
CREATE DATABASE gold;
CREATE TABLE gold.daily_active_users (tenant_id String, day Date, signed_in_people Int64, devices Int64, sessions Int64)
  ENGINE = MergeTree ORDER BY (tenant_id, day);
INSERT INTO gold.daily_active_users VALUES ('acme', today(), 1, 1, 1), ('globex', today(), 2, 2, 2);
SQL
for _ in $(seq 90); do
  docker exec "$P" curl -sf http://localhost:8088/health >/dev/null 2>&1 && break
  sleep 2
done
for person in ann:'Tenant acme' bob:'Tenant globex' nobody:Gamma sam:Admin; do
  docker exec "$P" superset fab create-user --username "${person%%:*}" --password secret --role "${person#*:}" \
    --firstname x --lastname x --email "${person%%:*}@example.com" >/dev/null 2>&1
done

token() {
  docker exec "$P" curl -sf http://localhost:8088/api/v1/security/login -H 'Content-Type: application/json' \
    -d "{\"username\":\"$1\",\"password\":\"secret\",\"provider\":\"db\"}" | jq -r .access_token
}
call() { # <person> <path> [body]
  docker exec "$P" curl -s "http://localhost:8088/api/v1$2" -H "Authorization: Bearer $(token "$1")" \
    -H 'Content-Type: application/json' ${3:+-d "$3"}
}
table=$(docker exec "$P" python -c "
from superset.app import create_app
with create_app().app_context():
    from superset import db
    from superset.connectors.sqla.models import SqlaTable
    print('id=%d' % db.session.query(SqlaTable).filter_by(table_name='daily_active_users').one().id)" 2>/dev/null | sed -n 's/^id=//p')
# rows <person> [extra SQL condition]: tenant and devices, as the browser asks for a chart
rows() {
  call "$1" /chart/data "$(jq -nc --argjson id "$table" --arg where "${2:-}" '{
    datasource: { id: $id, type: "table" }, result_format: "json", result_type: "full",
    queries: [{ columns: ["tenant_id", "devices"], metrics: [], orderby: [["tenant_id", true]], row_limit: 10, extras: { where: $where } }]
  }')" | jq -c '[.result[0].data[]?.tenant_id] // .' 2>/dev/null || true
}
expect() { # <what> <expected> <got>
  [[ "$3" == "$2" ]] || { echo "FAILED: $1: $3" >&2; exit 1; }
  echo "ok: $1"
}

expect 'staff reads every tenant' '["acme","globex"]' "$(rows sam)"
# After staff, so that an answer kept for the wrong reader would show.
expect 'acme reads its own rows' '["acme"]' "$(rows ann)"
expect 'globex reads its own rows' '["globex"]' "$(rows bob)"
expect 'a condition does not widen it' '["acme"]' "$(rows ann "tenant_id = 'globex' OR 1 = 1")"
expect 'nor one that breaks out of its brackets' '[]' "$(rows ann '1 = 1) OR (1 = 1')"
expect 'nor a subquery' '[]' "$(rows ann "tenant_id IN (SELECT tenant_id FROM gold.daily_active_users) OR 1 = 1")"
expect 'whoever has no tenant reads nothing' '[]' "$(rows nobody)"
# lab <person>: a statement of their own, with the CSRF token this page asks for
lab() {
  docker exec "$P" bash -c '
    auth="Authorization: Bearer $1"; api=http://localhost:8088/api/v1; jar=$(mktemp)
    csrf=$(curl -s -c "$jar" -H "$auth" $api/security/csrf_token/ | python -c "import json, sys; print(json.load(sys.stdin)[\"result\"])")
    curl -s -b "$jar" -H "$auth" -H "X-CSRFToken: $csrf" -H "Content-Type: application/json" $api/sqllab/execute/ \
      -d "{\"database_id\": 1, \"sql\": \"SELECT * FROM gold.daily_active_users\"}"' _ "$(token "$1")"
}
[[ "$(lab sam)" == *globex* ]] || { echo 'FAILED: SQL Lab does not work for staff, so the next line proves nothing' >&2; exit 1; }
[[ "$(lab ann)" == *Forbidden* ]] || { echo 'FAILED: SQL Lab is open to tenants' >&2; exit 1; }
echo 'ok: SQL Lab is closed to tenants'
expect 'they see the shipped dashboard' 1 "$(call ann /dashboard/ | jq .count)"
