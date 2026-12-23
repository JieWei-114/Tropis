-- Migration 005 — audit entries name the internal service that made a call.
--
-- Run: docker exec -i tropis_clickhouse clickhouse-client --multiquery \
--        < infra/clickhouse/migrations/005-audit-caller.sql
--
-- WHEN
-- Before the backend release that writes the column: ClickHouse refuses a
-- row with a column the table does not have, and a refused audit entry is
-- logged (audit.insert-failed) and lost. Older backends keep working after it.
--
-- WHAT
-- One metadata-only ALTER. Rows written before it read as '', as does every
-- call that did not come through the internal tier.
--
-- SAFE TO RE-RUN
-- ADD COLUMN IF NOT EXISTS is a no-op once the column exists.

ALTER TABLE logs.audit_log
    ADD COLUMN IF NOT EXISTS caller LowCardinality(String) DEFAULT '' AFTER actor_user_id;
