#!/bin/bash
# Two tenants on one Trino, with the rules and the login production has: each
# sees its own rows of gold and nothing else, whatever it asks. The lake is a
# catalog in memory here. Needs docker (CI, Data job).
set -euo pipefail
cd "$(dirname "$0")"

NAME=${TEST_PREFIX:-tropis}-trino-access
IMAGE=trinodb/trino:484
WORK=$(mktemp -d)
cleanup() {
  docker rm -fv "$NAME" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT
docker rm -fv "$NAME" >/dev/null 2>&1 || true

mkdir -p "$WORK"/{catalog,access,groups,people,tls}
cp rules.json "$WORK/access/"
echo 'connector.name=memory' | tee "$WORK/catalog/lake.properties" >"$WORK/catalog/clickhouse.properties"
printf 'staff:sam\ntenant-acme:ann,both\ntenant-globex:bob,both\n' >"$WORK/groups/groups.txt"
# Everybody's password is `secret`, as bcrypt.
docker run --rm httpd:2.4-alpine htpasswd -nbBC 10 x secret | cut -d: -f2 | head -1 >"$WORK/hash"
for person in sam ann bob both nobody; do echo "$person:$(cat "$WORK/hash")"; done >"$WORK/people/password.db"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -keyout "$WORK/key" -out "$WORK/cert" 2>/dev/null
cat "$WORK/key" "$WORK/cert" >"$WORK/tls/tls-combined.pem"
chmod -R a+rX "$WORK"

etc=/etc/trino
docker run -d --name "$NAME" -m 2g -e TRINO_INTERNAL_SECRET=for-this-test-only \
  -v "$PWD/access-control.properties:$etc/access-control.properties:ro" \
  -v "$PWD/group-provider.properties:$etc/group-provider.properties:ro" \
  -v "$PWD/login/config.properties:$etc/config.properties:ro" \
  -v "$PWD/login/password-authenticator.properties:$etc/password-authenticator.properties:ro" \
  -v "$WORK/catalog:$etc/catalog:ro" -v "$WORK/access:$etc/access:ro" -v "$WORK/groups:$etc/groups:ro" \
  -v "$WORK/people:$etc/people:ro" -v "$WORK/tls:$etc/tls:ro" "$IMAGE" >/dev/null

job() { docker exec "$NAME" trino --user "$1" --output-format TSV --execute "$2" 2>&1; }
# as <person> <sql>: over TLS, with the password
as() {
  docker exec -e TRINO_PASSWORD="${PASSWORD:-secret}" "$NAME" trino --server https://localhost:8443 --insecure \
    --user "$1" --password "${@:3}" --output-format TSV --execute "$2" 2>&1
}
for _ in $(seq 60); do
  [[ "$(job dbt 'SELECT 1')" == 1 ]] && break
  sleep 2
done

for schema in gold silver; do
  job dbt "CREATE SCHEMA lake.$schema; CREATE TABLE lake.$schema.daily AS
    SELECT * FROM (VALUES ('acme', 1), ('globex', 2)) t (tenant_id, devices)" >/dev/null
done
job dbt "CREATE SCHEMA clickhouse.gold; CREATE TABLE clickhouse.gold.daily AS SELECT 'globex' tenant_id" >/dev/null

fail() {
  echo "FAILED: $1" >&2
  echo "$2" >&2
  exit 1
}
expect() { # <what> <expected> <got>
  [[ "$3" == "$2" ]] || fail "$1" "$3"
  echo "ok: $1"
}
refused() { # <what> <got>
  [[ "$2" == *"Access Denied"* || "$2" == *"does not exist"* || "$2" == *"not registered"* ]] || fail "$1" "$2"
  echo "ok: $1"
}
two=$'acme\t1\nglobex\t2'
all='SELECT * FROM lake.gold.daily ORDER BY 1'

expect 'a job reads every tenant' "$two" "$(job dbt "$all")"
expect 'staff reads every tenant' "$two" "$(as sam "$all")"
expect 'acme reads its own rows' $'acme\t1' "$(as ann "$all")"
expect 'globex reads its own rows' $'globex\t2' "$(as bob "$all")"
expect 'whoever belongs to two reads both' "$two" "$(as both "$all")"
expect 'a condition does not widen it' 'acme' "$(as ann "SELECT tenant_id FROM lake.gold.daily WHERE tenant_id = 'globex' OR true")"
expect 'nor does a sum' '1' "$(as ann 'SELECT sum(devices) FROM lake.gold.daily')"
# As TrinoWarehouseAdapter asks: with its own limit on the time a query takes.
backend() { docker exec "$NAME" trino --user tropis --session query_max_run_time=2m --output-format TSV --execute "$1" 2>&1; }
expect 'the backend reads the tenant it exports for' 'acme	1' "$(backend "SELECT * FROM lake.gold.daily WHERE tenant_id = 'acme'")"
refused 'and of the lake only gold' "$(backend 'SELECT * FROM lake.silver.daily')"
refused 'and writes nothing' "$(backend "INSERT INTO lake.gold.daily VALUES ('acme', 9)")"
refused 'people in no group read nothing' "$(as nobody "$all")"
refused 'silver, with its pseudonyms, is closed to tenants' "$(as ann 'SELECT * FROM lake.silver.daily')"
refused 'so is the hot store' "$(as ann 'SELECT * FROM clickhouse.gold.daily')"
refused 'and writing' "$(as ann "INSERT INTO lake.gold.daily VALUES ('acme', 9)")"
refused 'and a view of the whole' "$(as ann 'CREATE VIEW lake.gold.v AS SELECT * FROM lake.gold.daily')"
refused 'and what others ask' "$(as ann 'SELECT query FROM system.runtime.queries')"
expect 'they find the tables they may read' 'daily' "$(as ann 'SHOW TABLES FROM lake.gold')"
refused 'nobody acts as somebody else' "$(as ann "$all" --session-user bob)"
[[ "$(PASSWORD=wrong as ann "$all")" == *"Authentication failed"* ]] || fail 'a wrong password' "$(PASSWORD=wrong as ann "$all")"
echo 'ok: a wrong password is refused'
