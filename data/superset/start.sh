#!/bin/bash
# Brings Superset's own database up to date, loads the dashboards that Git
# holds over the ones it has, keeps the tenants apart in them, and serves.
set -euo pipefail

superset db upgrade
superset fab create-admin --username "$SUPERSET_ADMIN" --password "$SUPERSET_ADMIN_PASSWORD" \
  --firstname Tropis --lastname Admin --email admin@tropis.local >/dev/null || true # it exists
# Then a new password in the environment must still take the old one's place.
superset fab reset-password --username "$SUPERSET_ADMIN" --password "$SUPERSET_ADMIN_PASSWORD" >/dev/null
superset init

# Where ClickHouse is differs from place to place, so Git does not say.
dashboards=$(mktemp -d)
cp -R /opt/tropis/dashboards/. "$dashboards"
echo "sqlalchemy_uri: '$SUPERSET_CLICKHOUSE_URI'" >>"$dashboards/databases/ClickHouse.yaml"
superset import-directory --overwrite "$dashboards"
rm -r "$dashboards"
python /opt/tropis/tenants.py

exec gunicorn --bind 0.0.0.0:8088 --workers 1 --threads 8 --worker-class gthread --timeout 60 'superset.app:create_app()'
