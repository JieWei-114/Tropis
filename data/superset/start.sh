#!/bin/bash
# Brings Superset's own database up to date, loads the dashboards that Git
# holds over the ones it has, and serves.
set -euo pipefail

superset db upgrade
superset fab create-admin --username "$SUPERSET_ADMIN" --password "$SUPERSET_ADMIN_PASSWORD" \
  --firstname Tropis --lastname Admin --email admin@tropis.local >/dev/null || true # it exists
superset init
superset import-directory --overwrite /opt/tropis/dashboards

exec gunicorn --bind 0.0.0.0:8088 --workers 1 --threads 8 --worker-class gthread --timeout 60 'superset.app:create_app()'
