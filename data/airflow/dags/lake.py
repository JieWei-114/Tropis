"""The lake's schedule: build the models each hour, reconcile each day.

Airflow runs the data's pipelines; the app's own processes stay in Temporal
(docs/tech-decisions.md).
"""

from datetime import datetime, timedelta

from airflow.providers.standard.operators.bash import BashOperator
from airflow.sdk import DAG

DBT = "cd /opt/tropis/dbt && /home/airflow/dbt/bin/dbt --no-use-colors "

CHECK = "/home/airflow/quality/bin/python /opt/tropis/quality/bronze_checks.py "

common = {
    "start_date": datetime(2026, 1, 1),
    # What the models read is what is there now: running a missed hour again
    # would build the same thing twice.
    "catchup": False,
    # Two runs at once would add the same new rows to silver.
    "max_active_runs": 1,
    "tags": ["lake"],
}

with DAG(
    "lake_models",
    description="Check what arrived in bronze, then build and test silver and gold",
    schedule="@hourly",
    default_args={
        "retries": 2,
        "retry_delay": timedelta(minutes=2),
        "execution_timeout": timedelta(minutes=30),
    },
    **common,
):
    BashOperator(task_id="bronze_is_private", bash_command=CHECK + "private") >> BashOperator(
        task_id="build_models", bash_command=DBT + "build --exclude tag:reconcile"
    )
    BashOperator(task_id="bronze_is_plausible", bash_command=CHECK + "plausible")

with DAG(
    "lake_reconcile",
    description="Does the lake hold the same events as ClickHouse, for the days that are over?",
    schedule="30 2 * * *",
    default_args={"execution_timeout": timedelta(minutes=30)},
    **common,
):
    BashOperator(task_id="compare_with_clickhouse", bash_command=DBT + "test --select tag:reconcile")
