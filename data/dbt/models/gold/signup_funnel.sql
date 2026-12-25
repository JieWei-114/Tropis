-- Devices by the day they were first seen, and how far each has come since.
-- A later step counts only with the ones before it, so no step exceeds the
-- last. A device is new after a sign-out, when the tracker drops its id;
-- a 'poll.answer' has an id of its own that is no device's.
--
-- Silver forgets after 13 months, and a device whose first events are gone looks
-- new on the next day it is seen, without its registration. So the oldest month
-- is only looked at for who was there already, and its days are left out. One
-- that stayed away for longer than what is kept before its return still counts
-- as new.
with devices as (
    select
        tenant_id,
        anonymous_id,
        min(received_at) as visited_at,
        min(received_at) filter (where event_name = 'user.register') as registered_at,
        max(received_at) filter (where event_name = 'user.login') as signed_in_at
    from {{ ref('tracking_events') }}
    where event_name <> 'poll.answer'
    group by 1, 2
)
select
    tenant_id,
    cast(visited_at at time zone 'UTC' as date) as day,
    count(*) as visited,
    count(registered_at) as registered,
    count(*) filter (where signed_in_at >= registered_at) as signed_in
from devices
where cast(visited_at at time zone 'UTC' as date) > {{ kept_since(12) }}
group by 1, 2
