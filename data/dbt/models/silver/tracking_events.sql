{{ config(
    materialized='incremental',
    incremental_strategy='merge',
    unique_key=['tenant_id', 'event_id'],
    on_schema_change='append_new_columns',
    properties={"format": "'PARQUET'", "partitioning": "ARRAY['day(received_at)']"}
) }}

{{ each_event_once(source('bronze', 'tracking_events'), 'received_at') }}

select
    tenant_id, event_id, event_name, anonymous_id, person, session_id, page, referrer,
    user_agent, screen, props, event_time, received_at, loaded_at
from numbered n
where copy = 1
{% if is_incremental() %}
  and not exists (
      select 1 from {{ this }} t where t.tenant_id = n.tenant_id and t.event_id = n.event_id
  )
{% endif %}
