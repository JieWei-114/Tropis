-- Migration 004 — tracking events kept 13 months instead of two years.
--
-- Run: docker exec -i tropis_clickhouse clickhouse-client --multiquery \
--        < infra/clickhouse/migrations/004-tracking-retention.sql
--
-- WHY
-- Behaviour tracking is product analytics: thirteen months covers a
-- year-over-year comparison, and keeping more holds more personal behaviour
-- data than its purpose needs (docs/deployment.md#data-retention). Analytics
-- events and the audit trail keep their two years (003).
--
-- IRREVERSIBLE
-- Once applied, rows older than 13 months are dropped as parts merge and
-- cannot be recovered except from a backup. Apply it on purpose, after the
-- retention period is agreed, never as part of a routine deploy.
--
-- HOW
-- As 003: a metadata change (materialize_ttl_after_modify = 0); expired
-- monthly parts are dropped whole (ttl_only_drop_parts, set by 003).
--
-- SAFE TO RE-RUN
-- Setting the same TTL again changes nothing.

SET materialize_ttl_after_modify = 0;

ALTER TABLE logs.user_behavior_v2
    MODIFY TTL toDateTime(timestamp) + INTERVAL 13 MONTH;
