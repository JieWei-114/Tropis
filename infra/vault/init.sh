#!/bin/sh
# Vault init script — seeds all secrets + enables AppRole, Transit, and dynamic DB.
# Runs once as a one-shot Docker container after Vault is healthy.
#
# What this script does:
#   1. Writes all app secrets to KV v2 (secret/tropis)
#   2. Creates a read-only policy for the app
#   3. Enables AppRole auth and creates an app role
#   4. Enables Transit secrets engine and creates an encryption key
#   5. Enables Database secrets engine and configures dynamic PostgreSQL credentials
#   6. Prints credentials for copy-paste into .env

set -e

echo ">>> Waiting for Vault..."
until vault status >/dev/null 2>&1; do sleep 1; done
echo ">>> Vault ready."

# ── 1. KV v2 — all static secrets ────────────────────────────────────────────

vault secrets enable -path=secret kv-v2 2>/dev/null || true

vault kv put secret/tropis \
  PORT="3100" RPC_PUBLIC_PORT="50051" NODE_ENV="development" \
  CORS_ORIGIN="http://localhost:5173" LOG_LEVEL="info" \
  JWT_PRIVATE_KEY="YUyULvhdpgh0OL6iZsLemUTk_aY9TTkRN8fvCJPaoJ0" JWT_PUBLIC_KEYS="3XiUZ-fWtvsgK0hsMwD7jHf8kNvu0ZhER-hsDcLTVfQ" \
  AUTH_HMAC_KEY="dev-only-auth-hmac-key-change-me-32chars" AUTH_HMAC_KEY_PREVIOUS="" JWT_EXPIRES_IN="15m" \
  MONGODB_URI="mongodb://mongodb:27017/tropis" \
  REDIS_HOST="redis" REDIS_PORT="6379" REDIS_PASSWORD="" REDIS_STATE_PASSWORD="" REDIS_CACHE_PASSWORD="" \
  CLICKHOUSE_HOST="http://clickhouse:8123" CLICKHOUSE_USER="default" \
  CLICKHOUSE_PASSWORD="" CLICKHOUSE_DATABASE="logs" \
  AEROSPIKE_HOSTS="aerospike:3000" \
  PULSAR_SERVICE_URL="pulsar://pulsar:6650" PULSAR_TOKEN="" \
  OTEL_SERVICE_NAME="tropis-backend" \
  OTEL_EXPORTER_OTLP_ENDPOINT="http://otel-collector:4318" \
  POSTGRES_HOST="postgres" POSTGRES_PORT="5432" \
  POSTGRES_USER="tropis" POSTGRES_PASSWORD="tropis_dev_password" \
  POSTGRES_DB="tropis" POSTGRES_SSL="false" \
  ELASTICSEARCH_NODE="http://elasticsearch:9200" \
  S3_ENDPOINT="seaweedfs" S3_PORT="8333" S3_USE_SSL="false" \
  S3_ACCESS_KEY="tropis" S3_SECRET_KEY="tropis_dev_password" S3_REGION="us-east-1" S3_BUCKET="app-uploads" \
  SMTP_HOST="mailpit" SMTP_PORT="1025" SMTP_FROM="noreply@tropis.local" \
  SMTP_USER="" SMTP_PASS="" TEMPORAL_API_KEY="" \
  API_KEY_SEAL_KEY="NkfwXy2uB1mQ0Zr8sV5tKc3LhJpDeGiAoTnWqYx4R7E" API_KEY_SEAL_KEY_PREVIOUS="" SERVICE_CALLER_TOKENS="" LOG_HASH_KEY="dev-only-log-hash-key-change-me-32chars" SERVICE_TOKEN="dev-only-service-token-change-me-32chars" KEYS_SERVICE_TOKEN="dev-only-keys-service-token-change-me" KEYS_ADMIN_TOKEN="dev-only-keys-admin-token-change-me" \
  KEYS_DATA_TOKEN="dev-only-keys-data-token-change-me-32" USER_DATA_KEY="Vq3TzR8mWc1LxYp6HsKd0NfUjB4aGe9QoXiE2tC7rZw" USER_DATA_KEY_PREVIOUS="" \
  GOOGLE_CLIENT_ID="" GOOGLE_CLIENT_SECRET="" \
  GITHUB_CLIENT_ID="" GITHUB_CLIENT_SECRET="" TURNSTILE_SECRET_KEY="" \
  HARBOR_TRACK_API_KEY_ID="" HARBOR_TRACK_API_SECRET=""

# Grouped paths for human browsing in the UI
vault kv put secret/tropis/db \
  MONGODB_URI="mongodb://mongodb:27017/tropis" \
  POSTGRES_HOST="postgres" POSTGRES_PORT="5432" \
  POSTGRES_USER="tropis" POSTGRES_PASSWORD="tropis_dev_password" POSTGRES_DB="tropis" \
  CLICKHOUSE_HOST="http://clickhouse:8123" CLICKHOUSE_USER="default" \
  REDIS_HOST="redis" REDIS_PORT="6379" \
  ELASTICSEARCH_NODE="http://elasticsearch:9200"

vault kv put secret/tropis/auth \
  JWT_PRIVATE_KEY="YUyULvhdpgh0OL6iZsLemUTk_aY9TTkRN8fvCJPaoJ0" JWT_PUBLIC_KEYS="3XiUZ-fWtvsgK0hsMwD7jHf8kNvu0ZhER-hsDcLTVfQ" \
  AUTH_HMAC_KEY="dev-only-auth-hmac-key-change-me-32chars" AUTH_HMAC_KEY_PREVIOUS="" JWT_EXPIRES_IN="15m"

vault kv put secret/tropis/messaging \
  PULSAR_SERVICE_URL="pulsar://pulsar:6650" REDIS_HOST="redis" REDIS_PORT="6379"

vault kv put secret/tropis/storage \
  S3_ENDPOINT="seaweedfs" S3_PORT="8333" \
  S3_ACCESS_KEY="tropis" S3_SECRET_KEY="tropis_dev_password" S3_REGION="us-east-1" S3_BUCKET="app-uploads"

vault kv put secret/tropis/smtp \
  SMTP_HOST="mailpit" SMTP_PORT="1025" SMTP_FROM="noreply@tropis.local"

echo ">>> KV secrets written."

# ── 2. Policy ─────────────────────────────────────────────────────────────────

# The one copy of the policy lives next to this script (mounted at
# /vault-init by docker-compose.yml).
vault policy write tropis-app "$(dirname "$0")/policy.hcl"

echo ">>> Policy 'tropis-app' created."

# ── 3. AppRole auth ───────────────────────────────────────────────────────────
# Production pattern: CI/CD injects VAULT_SECRET_ID at deploy time, and the
# role limits it (e.g. secret_id_ttl=10m secret_id_num_uses=1) so a leaked
# one is useless. This dev role sets no limit (secret_id_ttl=0,
# secret_id_num_uses=0): the secret_id printed below goes into a local .env
# and keeps working across restarts.

vault auth enable approle 2>/dev/null || true

vault write auth/approle/role/tropis-app \
  policies="tropis-app" \
  token_ttl=1h \
  token_max_ttl=4h \
  secret_id_ttl=0 \
  secret_id_num_uses=0

ROLE_ID=$(vault read -field=role_id auth/approle/role/tropis-app/role-id)
SECRET_ID=$(vault write -f -field=secret_id auth/approle/role/tropis-app/secret-id)

echo ">>> AppRole created."

# ── 4. Transit secrets engine (encryption as a service) ──────────────────────
# App sends plaintext → Vault encrypts → returns vault:v1:... ciphertext.
# Encryption key never leaves Vault. Supports key rotation (re-encrypt old data).

vault secrets enable transit 2>/dev/null || true

vault write -f transit/keys/user-data \
  type=aes256-gcm96 \
  exportable=false \
  allow_plaintext_backup=false

echo ">>> Transit engine + 'user-data' key created."

# ── 5. Database secrets engine (dynamic PostgreSQL credentials) ───────────────
# Vault generates a temporary DB user (TTL=1h), revokes it automatically.
# The app never stores the DB password — it leases one fresh each boot.
# Requires PostgreSQL to be reachable at postgres:5432 from within Docker network.

vault secrets enable database 2>/dev/null || true

# Configure the PostgreSQL connection (using the static tropis to create dynamic users)
vault write database/config/tropis-postgres \
  plugin_name=postgresql-database-plugin \
  allowed_roles="tropis-app" \
  connection_url="postgresql://{{username}}:{{password}}@postgres:5432/tropis?sslmode=disable" \
  username="tropis" \
  password="tropis_dev_password" || echo "WARN: DB secrets engine config failed — PostgreSQL may not be ready. Re-run after postgres starts."

# Temp users with read/write on tropis. Each one is explicitly NOSUPERUSER
# NOBYPASSRLS (row-level security must apply to it) and a member of
# tropis_tenant_scope, the role RelationalPort.withTenant() switches to.
vault write database/roles/tropis-app \
  db_name=tropis-postgres \
  creation_statements="CREATE ROLE \"{{name}}\" WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD '{{password}}' VALID UNTIL '{{expiration}}'; GRANT tropis_tenant_scope TO \"{{name}}\"; GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO \"{{name}}\"; GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO \"{{name}}\";" \
  revocation_statements="REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM \"{{name}}\"; REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM \"{{name}}\"; REVOKE tropis_tenant_scope FROM \"{{name}}\"; DROP ROLE IF EXISTS \"{{name}}\";" \
  default_ttl="1h" \
  max_ttl="4h" || echo "WARN: DB role creation failed — will retry on next vault-init run."

echo ">>> Database secrets engine configured."

# ── Output ────────────────────────────────────────────────────────────────────

echo ""
echo "════════════════════════════════════════════════════════"
echo "  Vault initialised!"
echo ""
echo "  Web UI     : http://localhost:8200"
echo "  Root token : dev-root-token  (dev only)"
echo ""
echo "  ── Option A: Static token (simple) ─────────────────"
echo "  Add to apps/backend/.env:"
echo "  VAULT_ADDR=http://localhost:8200"
echo "  VAULT_TOKEN=dev-root-token"
echo "  VAULT_SECRET_PATH=secret/data/tropis"
echo ""
echo "  ── Option B: AppRole (production pattern) ──────────"
echo "  Add to apps/backend/.env:"
echo "  VAULT_ADDR=http://localhost:8200"
echo "  VAULT_ROLE_ID=$ROLE_ID"
echo "  VAULT_SECRET_ID=$SECRET_ID"
echo "  VAULT_SECRET_PATH=secret/data/tropis"
echo "════════════════════════════════════════════════════════"
