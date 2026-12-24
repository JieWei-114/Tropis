"""Brings the events ClickHouse has and the lake does not: behaviour from before
the lake began, and recorded events that were lost on their way to it.

    backfill.py 2026-01-01 2026-02-01     from the first day up to the second

Run it again after a failure: silver keeps each event once.
"""

import sys
from datetime import date, timedelta

from lake import EMAIL, MASK, clickhouse, person_key, session


def people(spark, table: str, where: str) -> None:
    # Pseudonyms are made here, not in Spark: its UI shows every plan, and the
    # key would be in it.
    found = clickhouse(spark, f"""
        SELECT DISTINCT toString(tenant_id) AS tenant_id, user_id FROM {table} WHERE user_id <> '' AND {where}""").collect()
    spark.createDataFrame(
        [(p.tenant_id, p.user_id, person_key(p.tenant_id, p.user_id)) for p in found],
        "tenant_id string, user_id string, person string",
    ).createOrReplaceTempView("people")


def masked(column: str) -> str:
    return f"regexp_replace({column}, r'{EMAIL}', '{MASK}')"


def behaviour(spark, day: date) -> None:
    where = f"timestamp >= toDateTime64('{day} 00:00:00', 3, 'UTC') AND timestamp < toDateTime64('{day + timedelta(1)} 00:00:00', 3, 'UTC')"
    people(spark, "logs.user_behavior_v2", where)
    clickhouse(spark, f"""
        SELECT toString(tenant_id) AS tenant_id, toString(event_id) AS event_id, toString(event_name) AS event_name,
               anonymous_id, user_id, session_id, page, referrer, user_agent, screen, props,
               toUnixTimestamp64Milli(timestamp) AS ms
        FROM logs.user_behavior_v2 FINAL WHERE {where}""").createOrReplaceTempView("history")
    # ClickHouse has only the browser's clock, so it stands in for the server's.
    spark.sql(f"""
        INSERT INTO lake.bronze.tracking_events
        SELECT h.tenant_id, h.event_id, h.event_name, h.anonymous_id, p.person, h.session_id, {masked("h.page")},
               {masked("h.referrer")}, {masked("h.user_agent")}, {masked("h.screen")}, {masked("h.props")},
               timestamp_millis(h.ms), timestamp_millis(h.ms)
        FROM history h LEFT JOIN people p ON p.tenant_id = h.tenant_id AND p.user_id = h.user_id""")


def recorded(spark, day: date) -> None:
    where = f"ts >= toUnixTimestamp64Milli(toDateTime64('{day} 00:00:00', 3, 'UTC')) AND ts < toUnixTimestamp64Milli(toDateTime64('{day + timedelta(1)} 00:00:00', 3, 'UTC'))"
    people(spark, "logs.analytics_events_v2", where)
    clickhouse(spark, f"""
        SELECT toString(tenant_id) AS tenant_id, event_id, toString(event_type) AS event_type, user_id, payload, ts
        FROM logs.analytics_events_v2 FINAL WHERE {where}""").createOrReplaceTempView("history")
    # ClickHouse does not know the id the event had in the outbox, by which silver
    # would see it twice: so only what the lake lacks, under an id of its own.
    spark.sql(f"""
        INSERT INTO lake.bronze.domain_events
        SELECT h.tenant_id, concat('clickhouse-', h.event_id), 'analytics.event.recorded', p.person,
               {masked("""to_json(named_struct('eventId', h.event_id, 'eventType', h.event_type,
                          'metadata', coalesce(try_parse_json(h.payload), parse_json('{}')), 'timestamp', h.ts))""")},
               timestamp_millis(h.ts)
        FROM history h LEFT JOIN people p ON p.tenant_id = h.tenant_id AND p.user_id = h.user_id
        WHERE NOT EXISTS (
            SELECT 1 FROM lake.bronze.domain_events d
            WHERE d.event_type = 'analytics.event.recorded' AND d.tenant_id = h.tenant_id
              AND get_json_object(d.data, '$.eventId') = h.event_id)""")


def main(first: date, until: date) -> None:
    spark = session(f"lake-backfill-{first}-{until}")
    for table, bring in (("tracking_events", behaviour), ("domain_events", recorded)):
        before = spark.table(f"lake.bronze.{table}").count()
        # A commit for each day: silver looks for files up to an hour older than
        # its newest, and one statement for a year writes for longer than that.
        for day in range((until - first).days):
            bring(spark, first + timedelta(day))
        added = spark.table(f"lake.bronze.{table}").count() - before
        print(f"event=lake.backfilled table={table} from={first} until={until} rows={added}")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(date.fromisoformat(sys.argv[1]), date.fromisoformat(sys.argv[2]))
