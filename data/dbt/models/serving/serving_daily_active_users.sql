{{ config(alias='daily_active_users') }}
select * from {{ ref('daily_active_users') }}
