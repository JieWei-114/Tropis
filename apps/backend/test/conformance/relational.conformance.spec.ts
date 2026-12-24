import { execFileSync } from 'child_process';
import { resolve } from 'path';
import type { Pool } from 'pg';
import { register } from 'prom-client';
import { POOL_WAIT_METRIC } from '../../src/infrastructure/connections/pool-metrics';
import { toTenantId } from '../../src/kernel/keyspace';
import { PostgresRelationalAdapter } from '../../src/infrastructure/relational/adapters/postgres/postgres-relational.adapter';
import { createPostgresPool } from '../../src/infrastructure/relational/adapters/postgres/postgres-relational.module';
import { describeRelationalPort } from '../../src/infrastructure/relational/__tests__/relational.conformance';
import { describeWithDocker } from '../support/docker';
import {
  readyOrStop,
  startContainer,
  waitUntil,
  type StartedContainer,
} from '../support/containers';

jest.setTimeout(240_000);

const BACKEND = resolve(__dirname, '../..');

const connect = (
  container: StartedContainer,
  user: string,
  password: string,
  database = 'conformance',
) => {
  const pool = createPostgresPool({
    host: container.host,
    port: container.port(5432),
    user,
    password,
    database,
  });
  return pool.query('SELECT 1').then(() => pool);
};

/**
 * The relational port against a real Postgres, as a superuser (which
 * bypasses RLS unless withTenant switches role) and as an ordinary owner role
 * like a deployment's application user; then the migrations in
 * infrastructure/vector/migrations on an empty database.
 */
describeWithDocker('Relational conformance (postgres)')(
  'Relational conformance (postgres)',
  () => {
    let container: StartedContainer;
    let admin: Pool;
    let app: Pool;

    beforeAll(async () => {
      container = startContainer({
        image: 'pgvector/pgvector:pg16',
        label: 'postgres-rls',
        ports: [5432],
        env: { POSTGRES_PASSWORD: 'conformance', POSTGRES_DB: 'conformance' },
      });
      await readyOrStop(container, () =>
        waitUntil(
          'postgres',
          async () => {
            admin = await connect(container, 'postgres', 'conformance');
            return true;
          },
          120_000,
          container,
        ),
      );
      await admin.query(
        `CREATE ROLE app_user LOGIN PASSWORD 'app' NOSUPERUSER CREATEROLE`,
      );
      await admin.query(`GRANT ALL ON SCHEMA public TO app_user`);
      // As infra/postgres/init.sql does for the application user.
      await admin.query(`CREATE ROLE tropis_tenant_scope NOLOGIN`);
      await admin.query(`GRANT tropis_tenant_scope TO app_user`);
      app = await connect(container, 'app_user', 'app');
    });

    afterAll(async () => {
      await app?.end();
      await admin?.end();
      await container?.stop();
    });

    describeRelationalPort(
      'postgres (superuser)',
      { make: () => new PostgresRelationalAdapter(admin) },
      { fencedOutsideTenant: false },
    );

    describeRelationalPort(
      'postgres (application owner)',
      { make: () => new PostgresRelationalAdapter(app) },
      { fencedOutsideTenant: true },
    );

    // Without the pool's 'error' listener this ends the test process.
    it('survives the server closing an idle connection', async () => {
      const pool = await connect(container, 'app_user', 'app');
      const port = new PostgresRelationalAdapter(pool);
      const lost = new Promise((resolve) => pool.once('error', resolve));
      await admin.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
         WHERE usename = 'app_user' AND pid = $1`,
        [
          (
            await port.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
          )[0].pid,
        ],
      );
      await lost;
      await expect(port.query('SELECT 1 AS n')).resolves.toEqual([{ n: 1 }]);
      await pool.end();
    });

    // The pool has 10 connections; the one that finds none free must be seen.
    it('measures the wait for a pool connection, by query and by transaction', async () => {
      const waits = async () => {
        const { values } = (await register
          .getSingleMetric(POOL_WAIT_METRIC)!
          .get()) as {
          values: {
            metricName?: string;
            labels: Record<string, unknown>;
            value: number;
          }[];
        };
        const of = (suffix: string) =>
          values.find(
            (v) =>
              v.metricName === `${POOL_WAIT_METRIC}_${suffix}` &&
              v.labels.pool === 'postgres' &&
              v.labels.outcome === 'ok',
          )!.value;
        return { count: of('count'), sum: of('sum') };
      };
      const port = new PostgresRelationalAdapter(app);
      const before = await waits();

      await Promise.all(
        Array.from({ length: 11 }, () => port.query('SELECT pg_sleep(0.3)')),
      );
      await port.withTenant(toTenantId('acme'), (tx) => tx.query('SELECT 1'));

      const after = await waits();
      expect(after.count - before.count).toBe(12);
      expect(after.sum - before.sum).toBeGreaterThan(0.25);
    });

    describe('migrations', () => {
      let db: Pool;

      const migrate = (...args: string[]) =>
        execFileSync(
          process.execPath,
          [
            resolve(
              BACKEND,
              'node_modules/node-pg-migrate/bin/node-pg-migrate.js',
            ),
            '-m',
            'src/infrastructure/vector/migrations/postgres',
            ...args,
          ],
          {
            cwd: BACKEND,
            env: {
              ...process.env,
              DATABASE_URL: `postgres://postgres:conformance@${container.host}:${container.port(5432)}/migrations`,
            },
            stdio: 'pipe',
          },
        );

      beforeAll(async () => {
        await admin.query(`CREATE DATABASE migrations`);
        migrate('up');
        db = await connect(container, 'postgres', 'conformance', 'migrations');
      });

      afterAll(async () => {
        await db?.end();
      });

      it('creates only the tables code reads, under forced tenant RLS', async () => {
        const { rows: tables } = await db.query<{ tablename: string }>(
          `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
        );
        expect(tables.map((t) => t.tablename)).toEqual([
          'pgmigrations',
          'vector_embeddings',
        ]);
        const {
          rows: [rls],
        } = await db.query<{ enabled: boolean; forced: boolean }>(
          `SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced
           FROM pg_class WHERE relname = 'vector_embeddings'`,
        );
        expect(rls).toEqual({ enabled: true, forced: true });
      });

      it('isolates tenants on the migrated table', async () => {
        const port = new PostgresRelationalAdapter(db);
        const A = toTenantId('tenant-a');
        const B = toTenantId('tenant-b');
        const vector = `[${Array.from({ length: 384 }, () => 0.1).join(',')}]`;
        await port.withTenant(A, (tx) =>
          tx.query(
            `INSERT INTO vector_embeddings (tenant_id, collection, id, embedding)
             VALUES ($1, 'c', 'x', $2::vector)`,
            [A, vector],
          ),
        );
        const seen = await port.withTenant(B, (tx) =>
          tx.query(`SELECT id FROM vector_embeddings`),
        );
        expect(seen).toEqual([]);
      });

      it('rolls back and re-applies cleanly', async () => {
        await db.end();
        migrate('down', '2');
        migrate('up');
        db = await connect(container, 'postgres', 'conformance', 'migrations');
        const {
          rows: [policy],
        } = await db.query<{ n: string }>(
          `SELECT count(*) AS n FROM pg_policies WHERE tablename = 'vector_embeddings'`,
        );
        expect(Number(policy?.n)).toBe(1);
      });
    });
  },
);
