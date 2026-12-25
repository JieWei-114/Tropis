-- Of the people who joined in one week, how many were active N weeks later.
-- A cohort whose week N had nobody active has no row for it, and neither has a
-- week that silver no longer holds whole: of the activity, or of the joining.
with cohorts as (
    select tenant_id, person, date_trunc('week', cast(created_at at time zone 'UTC' as date)) as cohort_week
    from {{ ref('users') }}
    where created_at is not null
),
sizes as (
    select tenant_id, cohort_week, count(*) as people from cohorts group by 1, 2
),
active as (
    select distinct
        tenant_id, person, date_trunc('week', cast(received_at at time zone 'UTC' as date)) as week
    from {{ ref('tracking_events') }}
    where person is not null
)
select
    c.tenant_id,
    c.cohort_week,
    date_diff('week', c.cohort_week, a.week) as weeks_later,
    s.people as cohort_people,
    count(*) as active_people
from cohorts c
join active a on a.tenant_id = c.tenant_id and a.person = c.person and a.week >= c.cohort_week
join sizes s on s.tenant_id = c.tenant_id and s.cohort_week = c.cohort_week
where a.week > {{ kept_since(13) }} and c.cohort_week > {{ kept_since(24) }}
group by 1, 2, 3, 4
