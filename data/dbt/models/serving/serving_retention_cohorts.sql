{{ config(alias='retention_cohorts') }}
select * from {{ ref('retention_cohorts') }}
