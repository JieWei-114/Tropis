# Superset with the ClickHouse driver and the dashboards of this folder.
FROM apache/superset:6.1.0

USER root
RUN uv pip install --python /app/.venv/bin/python --no-cache clickhouse-connect==1.14.0
USER superset

COPY superset_config.py /app/pythonpath/superset_config.py
COPY start.sh /opt/tropis/start.sh
COPY dashboards /opt/tropis/dashboards

ENTRYPOINT ["bash", "/opt/tropis/start.sh"]
