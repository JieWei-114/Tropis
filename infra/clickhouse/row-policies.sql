-- The tenant fence, held by the database: while a query carries the setting
-- SQL_tenant_id (the backend sends it with every tenant query, OlapClient),
-- these tables show that tenant's rows only, whatever the SQL says. The
-- backend also refuses SQL without a tenant predicate, but a text check cannot
-- see an `OR 1 = 1` or an unfiltered branch of a UNION.
--
-- Without the setting every row is visible: backups, the migrations and an
-- operator's own queries. Inserts and materialized views are not affected.
--
-- Loaded with the init scripts on an empty volume, and safe to run again on
-- any other: `docker exec -i tropis_clickhouse clickhouse-client --multiquery <`
-- this file, before the backend that relies on it.

CREATE ROW POLICY OR REPLACE tenant_fence ON logs.analytics_events_v2
    USING getSettingOrDefault('SQL_tenant_id', '') = ''
       OR tenant_id = getSettingOrDefault('SQL_tenant_id', '')
    TO ALL;

CREATE ROW POLICY OR REPLACE tenant_fence ON logs.analytics_minutely_v2_agg
    USING getSettingOrDefault('SQL_tenant_id', '') = ''
       OR tenant_id = getSettingOrDefault('SQL_tenant_id', '')
    TO ALL;

CREATE ROW POLICY OR REPLACE tenant_fence ON logs.user_behavior_v2
    USING getSettingOrDefault('SQL_tenant_id', '') = ''
       OR tenant_id = getSettingOrDefault('SQL_tenant_id', '')
    TO ALL;

CREATE ROW POLICY OR REPLACE tenant_fence ON logs.audit_log
    USING getSettingOrDefault('SQL_tenant_id', '') = ''
       OR tenant_id = getSettingOrDefault('SQL_tenant_id', '')
    TO ALL;
