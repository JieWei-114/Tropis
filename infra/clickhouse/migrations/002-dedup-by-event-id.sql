-- Migration 002 — deduplicate analytics and tracking rows by event id in the
-- store itself.
--
-- Run: docker exec -i tropis_clickhouse clickhouse-client --multiquery \
--        < infra/clickhouse/migrations/002-dedup-by-event-id.sql
--
-- WHY
-- Both writers are at-least-once: the Node consumers retry a message whose
-- insert outcome is unknown, and the Flink job replays every row since its
-- last checkpoint after a restart. On a plain MergeTree each replay is a
-- second row, so every count drifts upward. The Redis markers in front of the
-- Node consumers only save work; correctness has to hold in the store.
--
-- WHAT
-- New tables, side by side with the old ones (schemas are add-only):
--   logs.analytics_events_v2   ReplacingMergeTree, event_id last in ORDER BY
--   logs.user_behavior_v2      ReplacingMergeTree, event_id last in ORDER BY
--   logs.analytics_minutely_v2_agg + view logs.analytics_minutely_v2
--                              counts DISTINCT event ids per minute
--                              (uniqExact state), so a replayed insert that
--                              the view sees twice is still counted once.
-- Readers use FINAL on the *_v2 tables, so duplicates not merged yet are
-- collapsed at read time. A duplicate always has the same sort key (same
-- tenant, type and timestamp), so it lands in the same partition.
--
-- SAFE TO RE-RUN
-- Every CREATE is IF NOT EXISTS. The backfill copies the old tables into the
-- new ones; a second copy only adds duplicates, which the engines collapse
-- (and the minutely state counts once). Nothing is dropped, renamed or
-- exchanged, so no write is lost and no tenant is rewritten. merge() reads
-- the old table only when it exists, so on a fresh install (init scripts
-- create only *_v2) the backfill copies nothing.
--
-- ROLLOUT (docs/architecture.md, "ClickHouse deduplication")
--   1. Run this file.                 -> v2 tables exist and hold history
--   2. Deploy the backend / Flink job that writes and reads *_v2.
--   3. Run this file again.           -> copies rows old pods wrote to the
--                                        old tables during the rollout
--   4. The old tables are then unused; dropping them is a separate,
--      deliberate step once the v2 counts are verified.

CREATE DATABASE IF NOT EXISTS logs;

-- ── analytics ──────────────────────────────────────────────────────────────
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
PARTITION BY toYYYYMM(toDateTime(ts / 1000));

CREATE TABLE IF NOT EXISTS logs.analytics_minutely_v2_agg
(
    tenant_id    LowCardinality(String),
    window_start DateTime,
    event_type   LowCardinality(String),
    events       AggregateFunction(uniqExact, String)
)
ENGINE = AggregatingMergeTree()
ORDER BY (tenant_id, window_start, event_type)
PARTITION BY toYYYYMM(window_start);

-- Created before the backfill so the copied history fills the aggregate too.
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

INSERT INTO logs.analytics_events_v2
    (tenant_id, event_id, event_type, user_id, payload, ts, ingested_at)
SELECT tenant_id, event_id, event_type, user_id, payload, ts, ingested_at
FROM merge('logs', '^analytics_events(_v2)?$')
WHERE _table = 'analytics_events';

-- ── tracking ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS logs.user_behavior_v2
(
    event_id     UUID,
    event_name   LowCardinality(String),
    anonymous_id String,
    user_id      String,
    session_id   String,
    tenant_id    LowCardinality(String),
    page         String,
    referrer     String,
    user_agent   String,
    screen       String,
    props        String, -- JSON
    timestamp    DateTime64(3)
)
ENGINE = ReplacingMergeTree()
ORDER BY (tenant_id, event_name, timestamp, event_id)
PARTITION BY toYYYYMM(timestamp);

INSERT INTO logs.user_behavior_v2
SELECT event_id, event_name, anonymous_id, user_id, session_id, tenant_id,
       page, referrer, user_agent, screen, props, timestamp
FROM merge('logs', '^user_behavior(_v2)?$')
WHERE _table = 'user_behavior';
