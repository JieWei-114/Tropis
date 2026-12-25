select tenant_id, cast(received_at at time zone 'UTC' as date) as day, event_name as event, count(*) as events
from {{ ref('tracking_events') }}
where cast(received_at at time zone 'UTC' as date) > {{ kept_since(13) }}
group by 1, 2, 3
union all
select tenant_id, cast(event_time at time zone 'UTC' as date), event_type, count(*)
from {{ ref('domain_events') }}
where tenant_id is not null
  and cast(event_time at time zone 'UTC' as date) > {{ kept_since(24) }}
group by 1, 2, 3
