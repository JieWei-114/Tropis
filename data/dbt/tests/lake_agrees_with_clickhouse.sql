{{ config(tags=['reconcile']) }}

-- The lake and ClickHouse hear of an analytics event on different ways (the
-- outbox through Debezium; the relay through Pulsar). On days both have
-- finished, a difference means one of them lost something. By the event's own
-- time on both sides: the outbox writes its a moment later, maybe after midnight.
with lake as (
    select
        tenant_id,
        cast(from_unixtime(cast(json_extract_scalar(data, '$.timestamp') as bigint) / 1000e0) at time zone 'UTC' as date) as day,
        count(*) as events
    from {{ ref('domain_events') }} d
    where event_type = 'analytics.event.recorded'
      -- Who was erased since the night is gone from ClickHouse and still here.
      and not exists (
          select 1 from {{ source('bronze', 'domain_events') }} e
          where e.event_type = 'identity.user.erased' and e.tenant_id = d.tenant_id and e.person = d.person
      )
    group by 1, 2
),
clickhouse as (
    select
        tenant_id,
        cast(from_unixtime(ts / 1000e0) at time zone 'UTC' as date) as day,
        count(distinct event_id) as events
    from clickhouse.logs.analytics_events_v2
    group by 1, 2
)
select coalesce(l.tenant_id, c.tenant_id) as tenant_id, coalesce(l.day, c.day) as day, l.events as lake, c.events as clickhouse
from lake l
full join clickhouse c on c.tenant_id = l.tenant_id and c.day = l.day
where coalesce(l.day, c.day) > (select min(day) from lake) -- the day the lake began is not whole
  and coalesce(l.day, c.day) < cast(current_timestamp at time zone 'UTC' as date)
  and coalesce(l.events, 0) <> coalesce(c.events, 0)
