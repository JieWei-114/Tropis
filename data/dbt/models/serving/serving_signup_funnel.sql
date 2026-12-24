{{ config(alias='signup_funnel') }}
select * from {{ ref('signup_funnel') }}
