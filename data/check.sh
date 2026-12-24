#!/bin/bash
# What can be checked of the lake's schedule without a lake; CI runs it inside
# the image it ships (ci-data.yml):
#   docker run --rm --entrypoint bash -v "$PWD/data/check.sh:/check.sh:ro" <lake-airflow> /check.sh
set -euo pipefail

# The settings a deployment gives; nothing is connected to.
export DO_NOT_TRACK=1 AIRFLOW__CORE__LOAD_EXAMPLES=false LAKE_PERSON_KEY=none SPARK_REMOTE=none \
  TRINO_HOST=none TRINO_PORT=1 CLICKHOUSE_JDBC_URL=none CLICKHOUSE_USER=none CLICKHOUSE_PASSWORD=none
cd /opt/tropis

echo '── every DAG loads'
python - <<'PY'
from airflow.dag_processing.dagbag import DagBag

bag = DagBag("/opt/airflow/dags")
assert not bag.import_errors, bag.import_errors
assert bag.dags, "no DAG found"
print(*sorted(bag.dags), sep="\n")
PY

echo '── the dbt project parses, without a warning'
/home/airflow/dbt/bin/dbt --quiet --warn-error parse --project-dir dbt --profiles-dir dbt --target-path /tmp/dbt --log-path /tmp/dbt

echo '── the quality checks load'
(cd quality && /home/airflow/quality/bin/python -c 'import bronze_checks')

echo '── the metrics'
/home/airflow/quality/bin/python -m unittest discover watch/tests

echo '── the Spark scripts'
/home/airflow/spark/bin/python -m unittest discover spark/tests
