{% test each_once(model, columns) %}
select {{ columns | join(', ') }}, count(*) as copies
from {{ model }}
group by {{ columns | join(', ') }}
having count(*) > 1
{% endtest %}

{% test never_true(model, condition) %}
select * from {{ model }} where {{ condition }}
{% endtest %}
