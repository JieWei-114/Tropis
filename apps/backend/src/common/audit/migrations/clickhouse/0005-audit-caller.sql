-- Audit entries name the internal service that made a call.
--
-- WHEN
-- Before the backend release that writes the column: ClickHouse refuses a
-- row with a column the table does not have, and a refused audit entry is
-- logged (audit.insert-failed) and lost. Older backends keep working after it.
--
-- WHAT
-- One metadata-only ALTER. Rows written before it read as '', as does every
-- call that did not come through the internal tier.

ALTER TABLE logs.audit_log
    ADD COLUMN IF NOT EXISTS caller LowCardinality(String) DEFAULT '' AFTER actor_user_id;
