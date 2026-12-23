-- Run once before starting the backend or Flink job.
-- docker exec -i tropis_clickhouse clickhouse-client < infra/clickhouse/init-analytics.sql
--
-- tenant_id leads every ORDER BY: these tables are read exclusively through
-- per-tenant queries, so it is the most selective prefix, and having it in the
-- primary key is what lets ClickHouse skip other tenants' granules instead of
-- scanning them and filtering. It also makes a missing WHERE clause a
-- performance problem rather than a data leak waiting to happen.

CREATE DATABASE IF NOT EXISTS logs;

-- Writers are at-least-once (Node consumer retries, Flink checkpoint
-- replays), so the store deduplicates: analytics_events_v2 is a
-- ReplacingMergeTree with event_id last in its sort key, readers query it
-- with FINAL, and the per-minute aggregate counts distinct event ids. Existing
-- installs with the older tables: migrations/002-dedup-by-event-id.sql.
CREATE TABLE IF NOT EXISTS logs.analytics_events_v2
(
    tenant_id   LowCardinality(String),
    event_id    String,
    event_type  LowCardinality(String),
    user_id     String,
    payload     String,
    ts          Int64,
    ingested_at DateTime DEFAULT now()
)
ENGINE = ReplacingMergeTree()
ORDER BY (tenant_id, event_type, ts, event_id)
PARTITION BY toYYYYMM(toDateTime(ts / 1000))
-- Retention: two years, like logs.audit_log. Partitions are monthly, so
-- ttl_only_drop_parts expires whole parts instead of rewriting them.
TTL toDateTime(intDiv(ts, 1000)) + INTERVAL 2 YEAR
SETTINGS ttl_only_drop_parts = 1;

-- Aggregate table backing the materialized view. `events` is a uniqExact
-- state over event_id, so a replayed row the view sees twice counts once.
CREATE TABLE IF NOT EXISTS logs.analytics_minutely_v2_agg
(
    tenant_id    LowCardinality(String),
    window_start DateTime,
    event_type   LowCardinality(String),
    events       AggregateFunction(uniqExact, String)
)
ENGINE = AggregatingMergeTree()
ORDER BY (tenant_id, window_start, event_type)
PARTITION BY toYYYYMM(window_start)
TTL window_start + INTERVAL 2 YEAR
SETTINGS ttl_only_drop_parts = 1;

-- Materialized view that populates the aggregate on insert.
-- tenant_id must be in the GROUP BY, otherwise minutes would be summed across
-- tenants and every tenant would see the whole cluster's traffic.
CREATE MATERIALIZED VIEW IF NOT EXISTS logs.analytics_minutely_v2
TO logs.analytics_minutely_v2_agg
AS
SELECT
    tenant_id,
    toStartOfMinute(toDateTime(ts / 1000)) AS window_start,
    event_type,
    uniqExactState(event_id)               AS events
FROM logs.analytics_events_v2
GROUP BY tenant_id, window_start, event_type;
