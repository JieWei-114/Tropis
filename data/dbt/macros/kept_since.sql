{#
  The day `months` ago. Silver drops its rows at that age (RETENTION in
  data/spark/lake.py: behaviour 13 months, domain events 24) by the hour, so
  that day is not whole; gold, built anew from silver, begins after it.
  `today` is set by the unit tests only.
#}
{% macro kept_since(months) -%}
date_add('month', -{{ months }}, {{ var('today', "cast(current_timestamp at time zone 'UTC' as date)") }})
{%- endmacro %}
