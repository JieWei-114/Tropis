-- Lets the backend see how far the deletions it asked for are.
--
-- Erasing a person rewrites whole parts, which can take longer than a message
-- handler may run, so the backend submits the deletion and then looks for it in
-- system.mutations (ClickHouseOlapDriver.deleteRows). ClickHouse shows an
-- account only the tables it may read there.
--
-- ROLLOUT
-- The migrating account must be allowed to give this right
-- (docs/deployment.md, "Before a rollout", step 1). Migrate before the backend
-- release that needs it: without it no erasure in ClickHouse is ever done.
GRANT SELECT(database, table, command, is_done, latest_fail_reason)
    ON system.mutations TO tropis_backend;
