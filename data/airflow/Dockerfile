# Airflow with what its tasks run. dbt, Great Expectations and Spark's client
# each get their own environment: they pin versions of the same libraries differently.
FROM apache/airflow:slim-3.4.1-python3.12

RUN pip install --no-cache-dir "apache-airflow==${AIRFLOW_VERSION}" apache-airflow-providers-postgres \
  apache-airflow-providers-openlineage \
  --constraint "https://raw.githubusercontent.com/apache/airflow/constraints-${AIRFLOW_VERSION}/constraints-3.12.txt"

COPY dbt/requirements.txt /tmp/dbt.txt
COPY quality/requirements.txt /tmp/quality.txt
COPY spark/requirements.txt /tmp/spark.txt
RUN python -m venv /home/airflow/dbt && /home/airflow/dbt/bin/pip install --no-cache-dir -r /tmp/dbt.txt \
  && python -m venv /home/airflow/quality && /home/airflow/quality/bin/pip install --no-cache-dir -r /tmp/quality.txt \
  && python -m venv /home/airflow/spark && /home/airflow/spark/bin/pip install --no-cache-dir -r /tmp/spark.txt

COPY dbt /opt/tropis/dbt
COPY quality /opt/tropis/quality
COPY spark /opt/tropis/spark
COPY watch /opt/tropis/watch
COPY airflow/dags /opt/airflow/dags
