{{ config(alias='events_per_tenant') }}
select * from {{ ref('events_per_tenant') }}
