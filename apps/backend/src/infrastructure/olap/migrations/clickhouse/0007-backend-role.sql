-- What the serving roles of the backend may do, as a role that their account
-- holds (docs/deployment.md, "Before a rollout"). A table that a later
-- migration adds is granted in that migration.
--
-- The audit trail can be written and read, not changed: whoever takes over the
-- backend cannot cover their tracks. The two event tables also take deletes,
-- which is how a person is erased. Nothing here creates, drops or grants.
CREATE ROLE IF NOT EXISTS tropis_backend;

GRANT SELECT, INSERT ON logs.audit_log TO tropis_backend;
GRANT SELECT, INSERT, ALTER DELETE ON logs.analytics_events_v2 TO tropis_backend;
GRANT SELECT, INSERT, ALTER DELETE ON logs.user_behavior_v2 TO tropis_backend;

-- The per-minute counts: read, and filled by the view at each insert.
GRANT SELECT ON logs.analytics_minutely_v2 TO tropis_backend;
GRANT SELECT ON logs.analytics_minutely_v2_agg TO tropis_backend;
