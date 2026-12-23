-- Top navigation paths: the ordered sequence of pages viewed per session,
-- ranked by how many sessions followed that exact sequence (last 30 days).
-- Table: logs.user_behavior_v2 (see ../init-tracking.sql)
--
-- Only 'page.view' events; sequences capped at the first 10 pages to keep
-- cardinality sane. groupArray preserves ORDER BY inside the subquery.

-- TENANT SCOPE: set this to the tenant you are analysing. logs.user_behavior_v2
-- is multi-tenant and tenant_id is its leading key column, so leaving the
-- filter out aggregates every tenant together (and reads the whole table).
SET param_tenant_id = 'acme';

SELECT
    arrayStringConcat(path_seq, ' → ') AS path,
    count()                            AS sessions
FROM
(
    SELECT
        session_id,
        arraySlice(groupArray(page), 1, 10) AS path_seq
    FROM
    (
        SELECT session_id, page, timestamp
        FROM logs.user_behavior_v2 FINAL
        WHERE tenant_id = {tenant_id:String}
          AND event_name = 'page.view'
          AND timestamp >= now() - INTERVAL 30 DAY
        ORDER BY session_id, timestamp
    )
    GROUP BY session_id
)
GROUP BY path
ORDER BY sessions DESC
LIMIT 20;
