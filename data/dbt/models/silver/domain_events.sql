{{ config(
    materialized='incremental',
    incremental_strategy='merge',
    unique_key=['tenant_id', 'event_id'],
    on_schema_change='append_new_columns',
    properties={"format": "'PARQUET'", "partitioning": "ARRAY['day(event_time)']"}
) }}

{{ each_event_once(source('bronze', 'domain_events'), 'event_time') }}

select tenant_id, event_id, event_type, person, data, event_time, loaded_at
from numbered n
where copy = 1
{% if is_incremental() %}
  and not exists (
      -- `is not distinct from`: an event of the platform has no tenant.
      select 1 from {{ this }} t
      where t.event_id = n.event_id and t.tenant_id is not distinct from n.tenant_id
  )
{% endif %}
