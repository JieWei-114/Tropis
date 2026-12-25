-- Runs once on a fresh compose volume, as `default`. The backend signs in as
-- `tropis_app`, held to the role `tropis_backend`, as in production; what the
-- role may do comes from the migrations (make migrate, as `default`).
-- On a volume from before it: docker exec -i tropis_clickhouse clickhouse-client --multiquery < infra/clickhouse/init.sql
CREATE ROLE IF NOT EXISTS tropis_backend;
CREATE USER IF NOT EXISTS tropis_app IDENTIFIED WITH no_password DEFAULT ROLE tropis_backend;
