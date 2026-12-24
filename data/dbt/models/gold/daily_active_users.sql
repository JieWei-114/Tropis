-- Days are UTC and by the server's clock: a browser's may be wrong.
select
    tenant_id,
    cast(received_at at time zone 'UTC' as date) as day,
    count(distinct person) as signed_in_people,
    count(distinct anonymous_id) as devices,
    count(distinct session_id) as sessions
from {{ ref('tracking_events') }}
group by 1, 2
