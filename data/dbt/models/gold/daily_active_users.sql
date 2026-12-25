-- Days are UTC and by the server's clock: a browser's may be wrong. A
-- 'poll.answer' has made-up ids for each answer, not a visitor's
-- (docs/tracking-plan.md).
select
    tenant_id,
    cast(received_at at time zone 'UTC' as date) as day,
    count(distinct person) as signed_in_people,
    count(distinct anonymous_id) as devices,
    count(distinct session_id) as sessions
from {{ ref('tracking_events') }}
where event_name <> 'poll.answer'
  and cast(received_at at time zone 'UTC' as date) > {{ kept_since(13) }}
group by 1, 2
