#!/usr/bin/env bash
# The nightly backup and the restore drill, each run as its CronJob says (the
# same images, commands, user and read-only root), against throwaway stores and
# an S3 server: a good backup passes, a damaged one does not. Needs docker, yq
# and jq (CI, Infra job).
set -euo pipefail
cd "$(dirname "$0")"

ROOT=$(cd ../../../.. && pwd)
P=${TEST_PREFIX:-tropis-drill-test}
WORK=$(mktemp -d)
cleanup() {
  docker rm -fv "$P-s3" "$P-mongo" "$P-pg" "$P-ch" "$P-push" >/dev/null 2>&1 || true
  docker volume rm "$P-work" >/dev/null 2>&1 || true
  docker network rm "$P" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT
cleanup
mkdir -p "$WORK"
MOUNT=(-e TZ=UTC) # what a component adds to every container

start() { docker run -d --rm --network "$P" --name "$P-$1" "${@:2}" >/dev/null; }
until_ok() {
  for _ in $(seq 90); do "$@" >/dev/null 2>&1 && return; sleep 1; done
  echo "not up: $*" >&2
  exit 1
}

# job <file> <CronJob>: its containers one after the other, as the kubelet would.
job() {
  local spec i
  docker volume rm "$P-work" >/dev/null 2>&1 || true
  docker volume create "$P-work" >/dev/null
  docker run --rm -v "$P-work:/w" busybox:1.37 chmod 777 /w
  spec=$(yq -o=json -I=0 "select(.kind == \"CronJob\") | .spec.jobTemplate.spec.template.spec" "$1")
  for i in $(jq -c '(.initContainers + .containers)[]' <<<"$spec" | jq -Rr '@base64'); do
    i=$(base64 -d <<<"$i")
    local cmd=()
    while IFS= read -r -d '' part; do cmd+=("$part"); done < <(jq -j '(.command + (.args // []))[] | . + "\u0000"' <<<"$i")
    docker run --rm --network "$P" --read-only --user 999:999 --cap-drop ALL \
      --memory "$(jq -r '.resources.limits.memory | ascii_downcase | rtrimstr("i")' <<<"$i")" \
      -v "$P-work:/backups" -v "$P-work:/drill" -v "$PWD:/script:ro" --tmpfs /tmp:mode=1777 \
      "${MOUNT[@]}" --env-file "$WORK/env" -e HOME=/tmp --entrypoint "${cmd[0]}" \
      "$(jq -r .image <<<"$i")" "${cmd[@]:1}" || return 1
  done
}
metric() { docker run --rm --network "$P" curlimages/curl:8.11.1 -fsS "http://$P-push:9091/metrics" | grep "^$1" | awk '{print $NF}'; }
ok() { echo "ok: $1"; }
# Not a bare [[ ]]: the bash of macOS goes on after one that is false.
is() { [[ "$2" -eq "$1" && -n "$2" ]] || { echo "expected $1, got '$2' (line ${BASH_LINENO[0]})" >&2; exit 1; }; }

cat >"$WORK/env" <<ENV
BACKUP_S3_BUCKET=backups
BACKUP_S3_ENDPOINT=http://$P-s3:8333
AWS_ACCESS_KEY_ID=drill
AWS_SECRET_ACCESS_KEY=drill-secret
AWS_DEFAULT_REGION=us-east-1
MONGODB_URI=mongodb://$P-mongo:27017/tropis
POSTGRES_HOST=$P-pg
POSTGRES_USER=tropis_backup
POSTGRES_PASSWORD=pg
POSTGRES_DB=tropis
OLAP_ADAPTER=clickhouse
CLICKHOUSE_HOST=http://$P-ch:8123
CLICKHOUSE_USER=tropis_backup
CLICKHOUSE_PASSWORD=ch
CLICKHOUSE_DATABASE=logs
OBJECTS_ADAPTER=s3
S3_ENDPOINT=$P-s3
S3_PORT=8333
S3_BUCKET=uploads
PUSHGATEWAY_URL=http://$P-push:9091
POD_NAMESPACE=tropis
ENV
cat >"$WORK/backups.xml" <<XML
<clickhouse><named_collections><tropis_backups>
  <url>http://$P-s3:8333/backups/</url>
  <access_key_id>drill</access_key_id><secret_access_key>drill-secret</secret_access_key>
</tropis_backups></named_collections></clickhouse>
XML
cat >"$WORK/admin.xml" <<XML
<clickhouse><users><default><named_collection_control>1</named_collection_control></default></users></clickhouse>
XML
chmod -R a+rX "$WORK"

docker network create "$P" >/dev/null
start s3 -e AWS_ACCESS_KEY_ID=drill -e AWS_SECRET_ACCESS_KEY=drill-secret chrislusf/seaweedfs:4.59 mini -dir=/data
start push prom/pushgateway:v1.11.1
start mongo mongo:7
start pg -e POSTGRES_PASSWORD=pg -e POSTGRES_DB=tropis pgvector/pgvector:pg16
start ch -e CLICKHOUSE_PASSWORD=admin -e CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT=1 \
  -v "$WORK/backups.xml:/etc/clickhouse-server/config.d/backups.xml:ro" \
  -v "$WORK/admin.xml:/etc/clickhouse-server/users.d/zz-admin.xml:ro" clickhouse/clickhouse-server:24

s3() { docker run --rm --network "$P" --env-file "$WORK/env" amazon/aws-cli:2.22.35 --endpoint-url "http://$P-s3:8333" "$@"; }
until_ok s3 s3 mb s3://backups
s3 s3 mb s3://uploads
put() { docker run --rm -i --network "$P" --env-file "$WORK/env" amazon/aws-cli:2.22.35 --endpoint-url "http://$P-s3:8333" s3 cp - "$1"; }
echo picture-1 | put s3://uploads/t.acme/avatars/u1/a.png
echo picture-2 | put "s3://uploads/t.globex/avatars/u2/b c.webp"
echo export | put s3://uploads/t.acme/metrics-exports/1.csv

until_ok docker exec "$P-mongo" mongosh --quiet --eval 1
docker exec "$P-mongo" mongosh --quiet tropis --eval '
  db.tenants.insertOne({ _id: "acme" });
  db.users.insertMany([{ email: "a@acme" }, { email: "b@acme" }]);
  db.users.createIndex({ email: 1 }, { unique: true });
  db.schema_migrations.insertOne({ _id: "0000" });' >/dev/null

# The accounts of docs/deployment.md#before-a-rollout.
until_ok docker exec "$P-pg" psql -h 127.0.0.1 -U postgres -d tropis -c 'SELECT 1'
docker exec -i "$P-pg" psql -q -v ON_ERROR_STOP=1 -U postgres -d tropis <<'SQL'
CREATE EXTENSION vector;
CREATE ROLE tropis_tenant_scope NOLOGIN;
CREATE ROLE tropis_backup LOGIN BYPASSRLS PASSWORD 'pg' IN ROLE pg_read_all_data;
CREATE TABLE user_vectors (tenant_id text, embedding vector(3));
ALTER TABLE user_vectors ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_fence ON user_vectors TO tropis_tenant_scope USING (tenant_id = current_setting('app.tenant_id'));
GRANT SELECT ON user_vectors TO tropis_tenant_scope;
INSERT INTO user_vectors VALUES ('acme', '[1,2,3]');
SQL

ch() { docker exec -i "$P-ch" clickhouse-client --password admin "$@"; }
until_ok ch -q 'SELECT 1'
printf '%s\n' "$ROOT"/apps/backend/src/{common/audit,infrastructure/olap,features/analytics,features/tracking}/migrations/clickhouse/*.sql |
  awk -F/ '{print $NF, $0}' | sort | cut -d' ' -f2 | while read -r sql; do
  grep -q '^-- only-if-table' "$sql" || ch --multiquery <"$sql"
done
ch --multiquery <<'SQL'
CREATE TABLE logs.schema_migrations (id String, applied_at DateTime DEFAULT now()) ENGINE = MergeTree ORDER BY id;
INSERT INTO logs.schema_migrations (id) VALUES ('0000');
INSERT INTO logs.audit_log_v2 (event_id, timestamp, action, tenant_id) VALUES ('e1', now(), 'user.update', 'acme');
CREATE USER tropis_backup IDENTIFIED BY 'ch';
GRANT BACKUP ON logs.* TO tropis_backup;
GRANT S3 ON *.* TO tropis_backup;
GRANT NAMED COLLECTION ON tropis_backups TO tropis_backup;
SQL

if job restore-drill.yaml restore-drill; then
  echo "an empty bucket passed" >&2
  exit 1
fi
is 0 "$(metric tropis_restore_drill_success)"
ok "an empty bucket does not pass"

job cronjob.yaml db-backup
job restore-drill.yaml restore-drill
is 1 "$(metric tropis_restore_drill_success)"
is 1 "$(metric 'tropis_restore_drill_store_success' | sort -u)"
is 4 "$(metric 'tropis_restore_drill_store_success' | wc -l)"
is 4 "$(metric 'tropis_restore_drill_store_rows{.*store="mongodb"')"
is 2 "$(metric 'tropis_restore_drill_store_rows{.*store="avatars"')"
ok "the night's backup is restored, all three stores and the pictures of it"

# A store and a picture damaged: the others are still tried, and the run fails.
stamp=$(s3 s3api list-objects-v2 --bucket backups --prefix dumps/ --delimiter / --query 'CommonPrefixes[-1].Prefix' --output text)
s3 s3 cp "s3://backups/${stamp}mongodb.archive.gz" - | head -c 200 >"$WORK/half.gz"
put "s3://backups/${stamp}mongodb.archive.gz" <"$WORK/half.gz"
echo other | put "s3://backups/${stamp}objects/t.acme/avatars/u1/a.png"
if job restore-drill.yaml restore-drill; then
  echo "a damaged dump passed" >&2
  exit 1
fi
is 0 "$(metric 'tropis_restore_drill_store_success{.*store="mongodb"')"
is 0 "$(metric 'tropis_restore_drill_store_success{.*store="avatars"')"
is 1 "$(metric 'tropis_restore_drill_store_success{.*store="clickhouse"')"
ok "a damaged dump and a damaged picture do not pass, and are named"

# The same stores once they ask for a certificate (components/mtls, which
# mounts it where MTLS_DIR says): the backup shows its own.
mkdir "$WORK/tls"
(
  cd "$WORK/tls"
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=ca -keyout ca.key -out ca.crt
  for name in server client; do
    openssl req -newkey rsa:2048 -nodes -subj /CN=tropis_backup -keyout "$name.key" -out "$name.csr"
    openssl x509 -req -days 1 -in "$name.csr" -CA ca.crt -CAkey ca.key -CAcreateserial -out "$name.crt" \
      -extfile <(echo "subjectAltName=DNS:$P-mongo,DNS:$P-pg,DNS:$P-ch")
  done
  mkdir mount && cp ca.crt mount/ && cp client.crt mount/tls.crt && cp client.key mount/tls.key
  cat server.crt server.key >server.pem
  printf 'local all all trust\nhostssl all all all scram-sha-256 clientcert=verify-full\n' >pg_hba.conf
  cat >clickhouse.xml <<XML
<clickhouse><https_port>8443</https_port><openSSL><server>
  <certificateFile>/tls/server.crt</certificateFile><privateKeyFile>/tls/server.key</privateKeyFile>
  <caConfig>/tls/ca.crt</caConfig><verificationMode>strict</verificationMode><loadDefaultCAFile>false</loadDefaultCAFile>
</server></openSSL></clickhouse>
XML
) 2>/dev/null
chmod -R a+rX "$WORK/tls"

docker rm -fv "$P-mongo" "$P-pg" "$P-ch" >/dev/null
start mongo -v "$WORK/tls:/tls:ro" mongo:7 --tlsMode requireTLS --tlsCertificateKeyFile /tls/server.pem --tlsCAFile /tls/ca.crt
start pg -e POSTGRES_PASSWORD=pg -e POSTGRES_DB=tropis -v "$WORK/tls:/tls:ro" --entrypoint bash pgvector/pgvector:pg16 -c '
  install -o postgres -m 600 /tls/server.key /var/lib/postgresql/server.key
  exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tls/server.crt -c ssl_key_file=/var/lib/postgresql/server.key \
    -c ssl_ca_file=/tls/ca.crt -c hba_file=/tls/pg_hba.conf'
start ch -e CLICKHOUSE_PASSWORD=admin -e CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT=1 -v "$WORK/tls:/tls:ro" \
  -v "$WORK/tls/clickhouse.xml:/etc/clickhouse-server/config.d/tls.xml:ro" \
  -v "$WORK/backups.xml:/etc/clickhouse-server/config.d/backups.xml:ro" \
  -v "$WORK/admin.xml:/etc/clickhouse-server/users.d/zz-admin.xml:ro" clickhouse/clickhouse-server:24
until_ok docker exec "$P-mongo" mongosh --quiet --tls --host "$P-mongo" --tlsCAFile /tls/ca.crt \
  --tlsCertificateKeyFile /tls/server.pem --eval 1
until_ok docker exec "$P-pg" psql -U postgres -d tropis -c 'SELECT 1'
sleep 2 # the server of the first start stops once
until_ok docker exec "$P-pg" psql -U postgres -d tropis \
  -c "CREATE ROLE tropis_backup LOGIN BYPASSRLS PASSWORD 'pg' IN ROLE pg_read_all_data"
until_ok ch -q 'SELECT 1'
ch --multiquery <<'SQL'
CREATE DATABASE logs;
CREATE TABLE logs.audit_log_v2 (id String) ENGINE = MergeTree ORDER BY id;
CREATE USER tropis_backup IDENTIFIED BY 'ch';
GRANT BACKUP ON logs.* TO tropis_backup;
GRANT S3 ON *.* TO tropis_backup;
GRANT NAMED COLLECTION ON tropis_backups TO tropis_backup;
SQL
sed -i.bak -e "s#^MONGODB_URI=.*#MONGODB_URI=mongodb://$P-mongo:27017/tropis?tls=true#" \
  -e "s#^CLICKHOUSE_HOST=.*#CLICKHOUSE_HOST=https://$P-ch:8443#" "$WORK/env"
echo POSTGRES_SSL=true >>"$WORK/env"
MOUNT=(-v "$WORK/tls/mount:/etc/tropis/tls:ro")
if job cronjob.yaml db-backup; then
  echo "a store took a backup without a certificate" >&2
  exit 1
fi
echo MTLS_DIR=/etc/tropis/tls >>"$WORK/env"
job cronjob.yaml db-backup
ok "stores that ask for a certificate are backed up too"
