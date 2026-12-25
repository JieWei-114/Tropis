"""What the Spark jobs of the lake share.

The jobs are Spark Connect clients: they send a plan to the Spark server
(SPARK_REMOTE) and hold neither Java nor the storage's credentials.
"""

import hashlib
import hmac
import os

from pyspark.sql import SparkSession

# Every table the jobs keep, and how long a row stays: as long as the same data
# stays in ClickHouse (docs/deployment.md, data retention). Gold holds counts
# only and is built anew each hour, from the days these periods leave whole
# (data/dbt/macros/kept_since.sql: change both).
RETENTION = {
    "lake.bronze.tracking_events": ("received_at", "13 MONTHS"),
    "lake.silver.tracking_events": ("received_at", "13 MONTHS"),
    "lake.bronze.domain_events": ("event_time", "2 YEARS"),
    "lake.silver.domain_events": ("event_time", "2 YEARS"),
}
ERASED = "identity.user.erased"
# The same as Emails in services/flink. Here it reads printed JSON, where a match
# must not begin inside an escape: \nada@example.com would lose its n.
EMAIL = r"(?<!\\(?:u[0-9a-fA-F]{0,3})?)[A-Za-z0-9._%+-]{1,64}(?:@|%40)(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}"
MASK = "[email]"


def session(name: str) -> SparkSession:
    return SparkSession.builder.appName(name).getOrCreate()


def person_key(tenant_id: str, user_id: str) -> str | None:
    """The same as PersonKey in services/flink, or a person would be two."""
    if not user_id:
        return None
    key = os.environ["LAKE_PERSON_KEY"].encode()
    if len(key) < 32:
        raise ValueError("LAKE_PERSON_KEY needs at least 32 characters")
    return hmac.new(key, tenant_id.encode() + b"\0" + user_id.encode(), hashlib.sha256).hexdigest()


def clickhouse(spark: SparkSession, query: str, first: str = ""):
    """`first` is a statement ClickHouse runs before the query."""
    options = clickhouse_options() | ({"sessionInitStatement": first} if first else {})
    return spark.read.format("jdbc").options(**options).option("query", query).load()


def clickhouse_options() -> dict:
    return {
        "url": os.environ["CLICKHOUSE_JDBC_URL"],
        "driver": "com.clickhouse.jdbc.ClickHouseDriver",
        # Spark reads a table's columns after writing to it, and knows no UUID.
        "jdbc_type_mappings": "UUID=java.lang.String",
        "user": os.environ.get("CLICKHOUSE_USER", "default"),
        "password": os.environ.get("CLICKHOUSE_PASSWORD", ""),
    }
