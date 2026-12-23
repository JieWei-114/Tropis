-- User-behavior tracking (product analytics instrumentation) events.
-- Fed by: SDK tracker → POST /api/v1/track → Pulsar "tracking-events"
--         → TrackingProcessor (apps/backend/.../modules/tracking/processors/)
-- Run once before starting the backend:
-- docker exec -i tropis_clickhouse clickhouse-client < infra/clickhouse/init-tracking.sql

CREATE DATABASE IF NOT EXISTS logs;

-- Every event carries a client-generated event_id; retries and broker
-- redeliveries can insert it twice, so the table deduplicates on it
-- (ReplacingMergeTree, event_id last in the sort key; readers use FINAL).
-- Existing installs with the older table: migrations/002-dedup-by-event-id.sql.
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
PARTITION BY toYYYYMM(timestamp)
-- Retention: 13 months (migrations/004-tracking-retention.sql); whole monthly
-- parts expire.
TTL toDateTime(timestamp) + INTERVAL 13 MONTH
SETTINGS ttl_only_drop_parts = 1;
