{{ config(materialized='table') }}

-- Each account as its events left it. `person` stands for the user everywhere
-- in the lake; who it is, only the app knows.
select
    tenant_id,
    person,
    min(event_time) filter (where event_type = 'identity.user.created') as created_at,
    max_by(json_extract_scalar(data, '$.invitedBy'), event_time)
        filter (where event_type = 'identity.user.created') as invited_by,
    max_by(json_extract_scalar(data, '$.status'), event_time)
        filter (where event_type = 'identity.user.updated') as status,
    max(event_time) filter (where event_type in ('identity.user.deleted', 'identity.user.erased')) as deleted_at,
    max(event_time) as changed_at
from {{ ref('domain_events') }}
where event_type like 'identity.user.%' and person is not null
group by tenant_id, person
