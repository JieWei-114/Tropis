# Superset with the ClickHouse driver and the dashboards of this folder.
FROM apache/superset:6.1.0-py312

USER root
# The second line replaces what the base image brings and CI's scan calls
# critical; look again whenever the base image moves.
RUN uv pip install --python /app/.venv/bin/python --no-cache clickhouse-connect==1.14.0 psycopg2-binary==2.9.12 \
    PyJWT==2.14.0 brotli==1.2.1 certifi==2026.10.18 pillow==13.0.0 \
  && pip uninstall -y -q uv \
  && apt-get update && apt-get upgrade -y && apt-get purge -y linux-libc-dev && rm -rf /var/lib/apt/lists/*
USER superset

COPY superset/superset_config.py /app/pythonpath/superset_config.py
COPY superset/start.sh superset/tenants.py /opt/tropis/
COPY superset/dashboards /opt/tropis/dashboards

ENTRYPOINT ["bash", "/opt/tropis/start.sh"]
