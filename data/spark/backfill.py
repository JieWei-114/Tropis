"""Brings the behaviour events ClickHouse kept from before the lake began.

    backfill.py 2026-01-01 2026-02-01     from the first day up to the second

Run it again after a failure: silver keeps each event once.
"""

import sys
from datetime import date

from lake import clickhouse, person_key, session


def main(first: date, until: date) -> None:
    spark = session(f"lake-backfill-{first}-{until}")
    days = f"timestamp >= toDateTime64('{first} 00:00:00', 3, 'UTC') AND timestamp < toDateTime64('{until} 00:00:00', 3, 'UTC')"
    # Pseudonyms are made here, not in Spark: its UI shows every plan, and the
    # key would be in it.
    people = clickhouse(spark, f"""
        SELECT DISTINCT toString(tenant_id) AS tenant_id, user_id
        FROM logs.user_behavior_v2 WHERE user_id <> '' AND {days}""").collect()
    spark.createDataFrame(
        [(p.tenant_id, p.user_id, person_key(p.tenant_id, p.user_id)) for p in people],
        "tenant_id string, user_id string, person string",
    ).createOrReplaceTempView("people")
    clickhouse(spark, f"""
        SELECT toString(tenant_id) AS tenant_id, toString(event_id) AS event_id, toString(event_name) AS event_name,
               anonymous_id, user_id, session_id, page, referrer, user_agent, screen, props,
               toUnixTimestamp64Milli(timestamp) AS ms
        FROM logs.user_behavior_v2 FINAL WHERE {days}""").createOrReplaceTempView("history")
    before = spark.table("lake.bronze.tracking_events").count()
    # ClickHouse has only the browser's clock, so it stands in for the server's.
    spark.sql("""
        INSERT INTO lake.bronze.tracking_events
        SELECT h.tenant_id, h.event_id, h.event_name, h.anonymous_id, p.person, h.session_id, h.page, h.referrer,
               h.user_agent, h.screen, h.props, timestamp_millis(h.ms), timestamp_millis(h.ms)
        FROM history h LEFT JOIN people p ON p.tenant_id = h.tenant_id AND p.user_id = h.user_id""")
    added = spark.table("lake.bronze.tracking_events").count() - before
    print(f"event=lake.backfilled from={first} until={until} rows={added} people={len(people)}")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(date.fromisoformat(sys.argv[1]), date.fromisoformat(sys.argv[2]))
