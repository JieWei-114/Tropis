"""The lake's schedule: build the models each hour, tidy up and reconcile each night.

Airflow runs the data's pipelines; the app's own processes stay in Temporal
(docs/tech-decisions.md).
"""

from datetime import datetime, timedelta

from airflow.providers.standard.operators.bash import BashOperator
from airflow.sdk import DAG, Asset, Param

# dbt-ol is dbt that also reports which table was made from which, when lineage
# is collected; it calls the `dbt` it finds on the path, and reports the way
# Airflow itself does.
DBT = """
cd /opt/tropis/dbt && export PATH="/home/airflow/dbt/bin:$PATH" dbt=dbt
if [ -n "$OPENLINEAGE_URL" ]; then
  export OPENLINEAGE__TRANSPORT="$AIRFLOW__OPENLINEAGE__TRANSPORT" dbt=dbt-ol
  unset OPENLINEAGE_URL
fi
"$dbt" """
CHECK = "/home/airflow/quality/bin/python /opt/tropis/quality/bronze_checks.py "

SPARK = "/home/airflow/spark/bin/python /opt/tropis/spark/"

common = {
    "start_date": datetime(2026, 1, 1),
    # What the models read is what is there now: running a missed hour again
    # would build the same thing twice.
    "catchup": False,
    # Of two runs at once Iceberg refuses the later one's commits.
    "max_active_runs": 1,
    "tags": ["lake"],
}

with DAG(
    "lake_models",
    description="Build and test silver and gold, and ask whether what arrived is plausible",
    schedule="@hourly",
    default_args={
        "retries": 2,
        "retry_delay": timedelta(minutes=2),
        "execution_timeout": timedelta(minutes=30),
    },
    **common,
):
    BashOperator(task_id="build_models", bash_command=DBT + "build --exclude tag:reconcile")
    BashOperator(task_id="bronze_is_plausible", bash_command=CHECK + "plausible")

# ClickHouse forgets an erased person within minutes and the lake at night: the
# two are compared once it has.
maintained = Asset("lake_maintained")

with DAG(
    "lake_maintain",
    description="Forget erased people, drop what is past its retention, join small files",
    schedule="0 3 * * *",
    default_args={
        "retries": 3,
        "retry_delay": timedelta(minutes=10),
        "execution_timeout": timedelta(hours=2),
    },
    **common,
):
    BashOperator(task_id="maintain", bash_command=SPARK + "maintain.py", outlets=[maintained])

with DAG(
    "lake_reconcile",
    description="Does the lake hold the same events as ClickHouse, for the days that are over, and name nobody?",
    schedule=[maintained],
    default_args={
        # Somebody may have been erased a moment ago, from only one of the two yet.
        "retries": 2,
        "retry_delay": timedelta(minutes=10),
        "execution_timeout": timedelta(minutes=30),
    },
    **common,
):
    BashOperator(task_id="compare_with_clickhouse", bash_command=DBT + "test --select tag:reconcile")
    BashOperator(task_id="bronze_is_private", bash_command=CHECK + "private")

# By hand, with a range of days: {"first": "2026-01-01", "until": "2026-02-01"}.
for name, script, description in (
    ("lake_backfill", "backfill.py", "Bring the lake the events only ClickHouse has"),
    ("lake_rebuild_clickhouse", "rebuild_clickhouse.py", "Give ClickHouse back the events it lost"),
):
    with DAG(
        name,
        description=description,
        schedule=None,
        params={
            day: Param(type="string", format="date", description=what)
            for day, what in (("first", "The first day"), ("until", "The day after the last"))
        },
        **common,
    ):
        # Through the environment: a value inside the command would be run by the shell.
        BashOperator(
            task_id=script.removesuffix(".py"),
            bash_command=SPARK + script + ' "$FIRST" "$UNTIL"',
            env={"FIRST": "{{ params.first }}", "UNTIL": "{{ params.until }}"},
            append_env=True,
        )
