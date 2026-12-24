-- The contract of the bronze tables (Trino SQL): what the Flink jobs write and
-- dbt reads. `polaris-init` made the namespace; `lake-tables` runs this file.
-- Add columns, never rename or retype one: old files keep the old shape.
--
-- Bronze is append-only and may hold a row twice (a job that is submitted anew
-- reads again from its subscription's cursor). Iceberg has no primary key that
-- would refuse the second; silver keeps one row per (tenant_id, event_id).
--
-- No name and no email enters the lake. `person` is HMAC-SHA256 of tenant and
-- user id under LAKE_PERSON_KEY: the same person is the same value in every
-- table, so rows join and an erasure finds them, and the lake alone does not
-- say who it is.

CREATE TABLE IF NOT EXISTS lake.bronze.tracking_events (
    tenant_id    varchar NOT NULL,
    event_id     varchar NOT NULL,
    event_name   varchar NOT NULL,
    anonymous_id varchar NOT NULL COMMENT 'The device id, made after consent',
    person       varchar COMMENT 'Null while signed out',
    session_id   varchar NOT NULL,
    page         varchar NOT NULL,
    referrer     varchar NOT NULL,
    user_agent   varchar NOT NULL,
    screen       varchar NOT NULL,
    props        varchar NOT NULL COMMENT 'JSON object, as sent',
    event_time   timestamp(6) with time zone NOT NULL COMMENT 'The client''s clock',
    received_at  timestamp(6) with time zone NOT NULL COMMENT 'The server''s clock'
)
COMMENT 'Behaviour events (docs/tracking-plan.md), from the bus topic tracking-events'
WITH (
    format = 'PARQUET',
    format_version = 2,
    -- received_at, not event_time: a client with a wrong clock would open a
    -- partition per wrong day.
    partitioning = ARRAY['day(received_at)'],
    sorted_by = ARRAY['tenant_id', 'event_name']
);

CREATE TABLE IF NOT EXISTS lake.bronze.domain_events (
    tenant_id  varchar COMMENT 'Null for an event of the platform itself',
    event_id   varchar NOT NULL,
    event_type varchar NOT NULL COMMENT 'CloudEvents type, e.g. identity.user.created',
    person     varchar COMMENT 'Whom the event is about, or who acted; null for nobody',
    data       varchar NOT NULL COMMENT 'JSON object: the fields OutboxRows lets through',
    event_time timestamp(6) with time zone NOT NULL
)
COMMENT 'Events of the outbox (proto/events), through Debezium and Kafka'
WITH (
    format = 'PARQUET',
    format_version = 2,
    partitioning = ARRAY['day(event_time)'],
    sorted_by = ARRAY['event_type', 'tenant_id']
);
