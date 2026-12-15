-- Migration 001 — add tenant_id to the pre-tenancy analytics event table.
--
-- Run: docker exec -i tropis_clickhouse clickhouse-client --multiquery \
--        < infra/clickhouse/migrations/001-add-tenant-id.sql
--
-- WHO NEEDS IT
-- Only installs whose logs.analytics_events was created before multi-tenancy
-- (no tenant_id column). Run it before 002-dedup-by-event-id.sql, which copies
-- tenant_id from that table into logs.analytics_events_v2. An install created
-- from the current init scripts has no logs.analytics_events: the statement
-- stops with UNKNOWN_TABLE and changes nothing.
--
-- WHAT
-- One metadata-only ALTER: the column is added with DEFAULT 'default', so
-- rows written before multi-tenancy read as the default tenant (they all
-- belong to it) and no part is rewritten. Writers keep running.
--
-- The tenant-first sort key is not built here. ClickHouse cannot add a new
-- leading key column in place, and a rebuild + EXCHANGE would lose writes
-- that land between the copy and the swap. The *_v2 tables from 002 carry
-- the tenant-first key; this table is only their source.
--
-- SAFE TO RE-RUN
-- ADD COLUMN IF NOT EXISTS is a no-op once the column exists: no row is
-- copied, no tenant is rewritten, nothing is dropped or swapped, and the
-- materialized view keeps running.

ALTER TABLE logs.analytics_events
    ADD COLUMN IF NOT EXISTS tenant_id LowCardinality(String) DEFAULT 'default' FIRST;
