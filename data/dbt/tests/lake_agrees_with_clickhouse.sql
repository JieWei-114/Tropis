{{ config(tags=['reconcile']) }}

-- The lake and ClickHouse hear of an analytics event on different ways (the
-- outbox through Debezium; the relay through Pulsar). On days both have
-- finished, a difference means one of them lost something.
with lake as (
    select tenant_id, cast(event_time at time zone 'UTC' as date) as day, count(*) as events
    from {{ ref('domain_events') }}
    where event_type = 'analytics.event.recorded'
    group by 1, 2
),
clickhouse as (
    select
        tenant_id,
        cast(from_unixtime_nanos(cast(ts as decimal(20, 0)) * 1000000) at time zone 'UTC' as date) as day,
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
