-- Migration 003 — retention on the analytics and tracking tables.
--
-- Run: docker exec -i tropis_clickhouse clickhouse-client --multiquery \
--        < infra/clickhouse/migrations/003-retention.sql
--
-- WHY
-- The event tables had no TTL, so they grew without bound; logs.audit_log
-- already keeps two years. The same two years now apply to the analytics
-- events, their per-minute aggregate and the tracking events (the init
-- scripts carry the same TTL for new installs). Run it after 002, which
-- creates the *_v2 tables.
--
-- HOW
-- MODIFY TTL with materialize_ttl_after_modify = 0, so the ALTER is a
-- metadata change and no part is rewritten now: expired rows go as parts
-- merge. ttl_only_drop_parts = 1 makes expiry drop whole monthly parts
-- (every table is partitioned by month) instead of rewriting them.
--
-- SAFE TO RE-RUN
-- Setting the same TTL and setting again changes nothing. It deletes only
-- rows older than two years, which is the retention this sets.

SET materialize_ttl_after_modify = 0;

ALTER TABLE logs.analytics_events_v2
    MODIFY TTL toDateTime(intDiv(ts, 1000)) + INTERVAL 2 YEAR;
ALTER TABLE logs.analytics_events_v2
    MODIFY SETTING ttl_only_drop_parts = 1;

ALTER TABLE logs.analytics_minutely_v2_agg
    MODIFY TTL window_start + INTERVAL 2 YEAR;
ALTER TABLE logs.analytics_minutely_v2_agg
    MODIFY SETTING ttl_only_drop_parts = 1;

ALTER TABLE logs.user_behavior_v2
    MODIFY TTL toDateTime(timestamp) + INTERVAL 2 YEAR;
ALTER TABLE logs.user_behavior_v2
    MODIFY SETTING ttl_only_drop_parts = 1;
