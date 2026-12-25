-- The audit trail counts an entry once, and says whom it was about.
--
-- WHY
-- The writer is at-least-once: when ClickHouse stored a row and the answer was
-- lost, the entry is written again. On logs.audit_log, a plain MergeTree with
-- no id, that is a second row nobody can tell from a repeated action.
--
-- WHAT
-- logs.audit_log_v2, a ReplacingMergeTree with event_id last in the sort key,
-- next to the old table (a sort key cannot gain a column that has data).
-- Read it with FINAL. A repeat has the same tenant, action and timestamp, so
-- it lands in the same partition and FINAL collapses it. `target` is new: the
-- id of the record acted on, or the keyed hash of the email of a refused
-- sign-in.
--
-- SAFE TO RE-RUN
-- The old rows are copied under an id made of their own columns, so a second
-- copy only adds repeats, which the engine collapses. Two old rows that agree
-- in everything, trace id and millisecond included, are one entry.
--
-- ROLLOUT
--   1. Migrate, before the backend release that writes the new table.
--   2. Roll out. Workers of the release before go on writing logs.audit_log.
--   3. Run the INSERT below once more, by hand: it copies what they wrote.
--   4. logs.audit_log is then unused. Dropping it is a step of its own.

CREATE TABLE IF NOT EXISTS logs.audit_log_v2
(
    event_id      String,                       -- the CloudEvents id of the entry
    timestamp     DateTime64(3),
    action        LowCardinality(String),       -- e.g. 'user.update', 'auth.login'
    actor_user_id String,                       -- empty when nobody was signed in
    caller        LowCardinality(String) DEFAULT '', -- internal service that made the call
    tenant_id     LowCardinality(String),       -- empty for an action of no tenant
    resource      String,                       -- 'POST /api/auth/login' or 'UserAdminRpcController.updateUser'
    target        String DEFAULT '',            -- whom or what it acted on: an id or 'hmac:…', never an email
    transport     LowCardinality(String),       -- 'http' | 'rpc' | 'ws'
    outcome       LowCardinality(String),       -- 'success' | 'error'
    error         String DEFAULT '',
    trace_id      String
)
ENGINE = ReplacingMergeTree()
ORDER BY (tenant_id, action, timestamp, event_id)
PARTITION BY toYYYYMM(timestamp)
TTL toDateTime(timestamp) + INTERVAL 2 YEAR
SETTINGS ttl_only_drop_parts = 1;

-- As on every tenant table (0006-tenant-row-policies).
CREATE ROW POLICY OR REPLACE tenant_fence ON logs.audit_log_v2
    USING getSettingOrDefault('SQL_tenant_id', '') = ''
       OR tenant_id = getSettingOrDefault('SQL_tenant_id', '')
    TO ALL;

-- Written and read, never changed (0007-backend-role).
GRANT SELECT, INSERT ON logs.audit_log_v2 TO tropis_backend;

INSERT INTO logs.audit_log_v2
    (event_id, timestamp, action, actor_user_id, caller, tenant_id, resource,
     transport, outcome, error, trace_id)
SELECT concat('old-', hex(sipHash128(timestamp, action, actor_user_id, caller,
                                     tenant_id, resource, transport, outcome,
                                     error, trace_id))),
       timestamp, action, actor_user_id, caller, tenant_id, resource,
       transport, outcome, error, trace_id
FROM logs.audit_log;
