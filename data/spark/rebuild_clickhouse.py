"""Puts back into ClickHouse the events it lost and the lake still has.

    rebuild_clickhouse.py 2026-01-01 2026-02-01     from the first day up to the second

Only rows ClickHouse does not have: the lake knows no user id, so its copy of a
row is the poorer one. For the same reason they come back without a user. When
that user is erased, maintain.py finds the rows by their event ids.
"""

import sys
from datetime import date

from lake import clickhouse, clickhouse_options, session
from maintain import erase

# Without the rows ClickHouse would not take, or would drop at once (time 0).
TABLES = {
    "logs.analytics_events_v2": """
        SELECT tenant_id, get_json_object(data, '$.eventId') AS event_id,
               get_json_object(data, '$.eventType') AS event_type, '' AS user_id,
               coalesce(get_json_object(data, '$.metadata'), '{{}}') AS payload,
               CAST(get_json_object(data, '$.timestamp') AS BIGINT) AS ts
        FROM lake.silver.domain_events
        WHERE event_type = 'analytics.event.recorded' AND event_time >= '{first}' AND event_time < '{until}'
          AND get_json_object(data, '$.eventId') IS NOT NULL AND get_json_object(data, '$.timestamp') IS NOT NULL""",
    "logs.user_behavior_v2": """
        SELECT event_id, event_name, anonymous_id, '' AS user_id, session_id, tenant_id, page, referrer,
               user_agent, screen, props, event_time AS timestamp
        FROM lake.silver.tracking_events
        WHERE received_at >= '{first}' AND received_at < '{until}' AND event_id RLIKE '^[0-9a-fA-F-]{{36}}$'""",
}

def main(first: date, until: date) -> None:
    spark = session(f"rebuild-clickhouse-{first}-{until}")
    spark.conf.set("spark.sql.session.timeZone", "UTC")
    erase(spark)  # or this would bring somebody back whom the night has yet to delete
    for table, query in TABLES.items():
        there = clickhouse(spark, f"SELECT DISTINCT toString(tenant_id) AS tenant_id, toString(event_id) AS event_id FROM {table}")
        lake = spark.sql(query.format(first=first, until=until))
        # Not cache(): the server keeps that beyond this script, computes it anew at
        # each later write to silver, and fails that write once the snapshot expired.
        missing = lake.join(there, ["tenant_id", "event_id"], "left_anti").select(lake.columns).localCheckpoint()
        rows = missing.count()
        missing.write.format("jdbc").options(**clickhouse_options()).option("dbtable", table).mode("append").save()
        print(f"event=lake.clickhouse-rebuilt table={table} from={first} until={until} rows={rows}")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(date.fromisoformat(sys.argv[1]), date.fromisoformat(sys.argv[2]))
