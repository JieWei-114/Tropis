{# A model's schema is the one it names, not `<profile schema>_<name>`. #}
{% macro generate_schema_name(custom_schema_name, node) -%}
  {{ custom_schema_name or target.schema }}
{%- endmacro %}

{#
  Rows of `source` that `this` does not have yet, each event once.

  New is what is in a file written since the last run, not what has a recent
  event time: rows that arrive days late, after an outage, are old by their own
  clock and would never be picked up. The hour of overlap costs a lookup; the
  anti-join keeps it from adding a row twice.
#}
{% macro each_event_once(relation, order_by) %}
with arrived as (
    select *, cast("$file_modified_time" as timestamp(6) with time zone) as loaded_at
    from {{ relation }}
    {% if is_incremental() %}
    where "$file_modified_time" > (
        select coalesce(max(loaded_at), timestamp '1970-01-01 00:00:00 UTC') - interval '1' hour from {{ this }}
    )
    {% endif %}
),
numbered as (
    select *, row_number() over (partition by tenant_id, event_id order by {{ order_by }}, loaded_at) as copy
    from arrived
)
{% endmacro %}
