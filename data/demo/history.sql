-- Sixty made-up days for the lake (Trino SQL), so its models and dashboards
-- have something to show. Three tenants, `demo-*`; nobody in it is real.
-- The same ids each time it runs on the same day: silver keeps each once. On
-- another day they are other rows: delete the three tenants first, as
-- data/tour.sh does.
--
-- Everything random comes from a hash of what it is about, so a person who
-- came back on Tuesday came back in every table.

INSERT INTO lake.bronze.tracking_events
WITH visitors AS (
    SELECT v,
           element_at(ARRAY['demo-north', 'demo-north', 'demo-north', 'demo-south', 'demo-south', 'demo-west'],
                      1 + mod(v, 6)) AS tenant_id,
           -- More people come as time goes on.
           60 - CAST(floor(60 * sqrt(v / 900.0)) AS integer) AS days_ago,
           from_big_endian_64(xxhash64(to_utf8('keen' || CAST(v AS varchar)))) AS dice
    FROM UNNEST(sequence(1, 900)) t (v)
),
visits AS (
    SELECT *, mod(abs(dice), 100) < 42 AS registers, d AS day_no
    FROM visitors CROSS JOIN UNNEST(sequence(0, 60)) t (d)
    WHERE d <= days_ago
      -- The first day; then only those who registered, fewer each week, and
      -- fewer at the weekend.
      AND (d = 0 OR (mod(abs(dice), 100) < 42
           AND mod(abs(from_big_endian_64(xxhash64(to_utf8(CAST(v AS varchar) || '/' || CAST(d AS varchar))))), 100)
               < 8 + 34 / (1 + d / 7)
                 - if(day_of_week(date_add('day', d - days_ago, current_date)) > 5, 6, 0)))
),
steps AS (
    SELECT visits.*, step, event_name,
           date_add('second',
               CAST(28800 + mod(abs(dice), 36000) + step * 40 AS integer),
               CAST(date_add('day', d - days_ago, current_date) AS timestamp(6) with time zone)) AS at
    FROM visits
    CROSS JOIN UNNEST(
        ARRAY['page.view', 'user.register', 'user.login', 'page.view', 'nav.click', 'button.click', 'page.view', 'nav.click', 'perf.web_vitals']
    ) WITH ORDINALITY t (event_name, step)
    WHERE (step = 1)
       OR (step = 2 AND d = 0 AND registers)
       -- One in eight registers and does not come in that day.
       OR (step = 3 AND registers AND (d > 0 OR mod(abs(dice), 8) > 0))
       OR (step > 3 AND registers AND mod(abs(dice) + d + step, 3) > 0)
)
SELECT tenant_id,
       CAST(uuid_v AS varchar),
       event_name,
       'demo-device-' || CAST(v AS varchar),
       if(registers AND (d > 0 OR step > 2), lower(to_hex(sha256(to_utf8('demo-person-' || CAST(v AS varchar)))))),
       'demo-' || CAST(v AS varchar) || '-' || CAST(d AS varchar),
       element_at(ARRAY['/', '/register', '/', '/analytics', '/analytics', '/users', '/users', '/stack', '/stack'], CAST(step AS integer)),
       '', 'demo', '1440x900', '{}', at, at
FROM (
    SELECT steps.*, CAST(md5(to_utf8('demo/' || CAST(v AS varchar) || '/' || CAST(d AS varchar) || '/' || CAST(step AS varchar)
        || '/' || CAST(current_date AS varchar))) AS uuid) AS uuid_v
    FROM steps
) s
WHERE at <= current_timestamp;

INSERT INTO lake.bronze.domain_events
SELECT tenant_id, 'demo-created-' || person, 'identity.user.created', person, '{}', min(event_time)
FROM lake.bronze.tracking_events
WHERE tenant_id LIKE 'demo-%' AND person IS NOT NULL
GROUP BY tenant_id, person;
