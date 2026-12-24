-- only-if-table: logs.analytics_events
-- by-hand: rows older than 13 months are deleted for good
--
-- Tracking events kept 13 months instead of two years.
--
-- WHY
-- Behaviour tracking is product analytics: thirteen months covers a
-- year-over-year comparison, and keeping more holds more personal behaviour
-- data than its purpose needs (docs/deployment.md#data-retention). Analytics
-- events and the audit trail keep their two years (0003).
--
-- IRREVERSIBLE
-- Once applied, rows older than 13 months are dropped as parts merge and
-- cannot be recovered except from a backup. So a deploy leaves it alone, and an
-- operator applies it once the retention period is agreed. New installs have
-- it from the start (0000-tracking-tables.sql).
--
-- HOW
-- As 0003: a metadata change (materialize_ttl_after_modify = 0); expired
-- monthly parts are dropped whole (ttl_only_drop_parts, set by 0003).
--
-- SAFE TO RE-RUN
-- Setting the same TTL again changes nothing.

SET materialize_ttl_after_modify = 0;

ALTER TABLE logs.user_behavior_v2
    MODIFY TTL toDateTime(timestamp) + INTERVAL 13 MONTH;
