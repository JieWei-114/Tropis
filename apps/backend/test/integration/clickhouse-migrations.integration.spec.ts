import { createClient, type ClickHouseClient } from '@clickhouse/client';
import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import { join } from 'path';
import { describeWithDocker } from '../support/docker';
import {
  readyOrStop,
  startContainer,
  waitUntil,
  type StartedContainer,
} from '../support/containers';

jest.setTimeout(240_000);

const MIGRATIONS = join(__dirname, '../../../../infra/clickhouse/migrations');
const INIT = join(__dirname, '../../../../infra/clickhouse');
const PASSWORD = 'migrations';

/**
 * The ClickHouse migrations run by hand against live data
 * (`clickhouse-client --multiquery < file`), so they must be safe to re-run:
 * a second run may not rewrite a tenant, drop a row or drop the view.
 */
describeWithDocker('ClickHouse migrations')('ClickHouse migrations', () => {
  let container: StartedContainer;
  let ch: ClickHouseClient;

  /** Runs a migration file exactly as the header documents it. */
  function runFile(path: string): void {
    execFileSync(
      'docker',
      [
        'exec',
        '-i',
        container.name,
        'clickhouse-client',
        '--password',
        PASSWORD,
        '--multiquery',
      ],
      { input: readFileSync(path), stdio: ['pipe', 'pipe', 'pipe'] },
    );
  }

  async function rows<T>(query: string): Promise<T[]> {
    const result = await ch.query({ query, format: 'JSONEachRow' });
    return result.json<T>();
  }

  async function countsByTenant(
    table: string,
  ): Promise<Record<string, number>> {
    const list = await rows<{ tenant_id: string; n: string }>(
      `SELECT tenant_id, count() AS n FROM ${table} GROUP BY tenant_id`,
    );
    return Object.fromEntries(list.map((r) => [r.tenant_id, Number(r.n)]));
  }

  async function tableExists(name: string): Promise<boolean> {
    const list = await rows<{ n: string }>(
      `SELECT count() AS n FROM system.tables WHERE database = 'logs' AND name = '${name}'`,
    );
    return Number(list[0].n) === 1;
  }

  beforeAll(async () => {
    container = startContainer({
      image: 'clickhouse/clickhouse-server:24',
      label: 'clickhouse-migrations',
      ports: [8123],
      env: {
        CLICKHOUSE_PASSWORD: PASSWORD,
        CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT: '1',
      },
    });
    ch = createClient({
      url: `http://${container.host}:${container.port(8123)}`,
      username: 'default',
      password: PASSWORD,
    });
    await readyOrStop(container, () =>
      waitUntil(
        'clickhouse',
        async () => {
          await ch.command({ query: 'SELECT 1' });
          return true;
        },
        120_000,
        container,
      ),
    );
  });

  afterAll(async () => {
    await ch?.close();
    await container?.stop();
  });

  beforeEach(async () => {
    await ch.command({ query: 'DROP DATABASE IF EXISTS logs SYNC' });
  });

  describe('001-add-tenant-id', () => {
    /** The analytics schema as installs created before multi-tenancy have it. */
    async function createPreTenancySchema(): Promise<void> {
      await ch.command({ query: 'CREATE DATABASE logs' });
      await ch.command({
        query: `CREATE TABLE logs.analytics_events
          (event_id String, event_type LowCardinality(String), user_id String,
           payload String, ts Int64, ingested_at DateTime DEFAULT now())
          ENGINE = MergeTree() ORDER BY (event_type, ts)
          PARTITION BY toYYYYMM(toDateTime(ts / 1000))`,
      });
      await ch.command({
        query: `CREATE TABLE logs.analytics_minutely_agg
          (window_start DateTime, event_type LowCardinality(String), event_count UInt64)
          ENGINE = SummingMergeTree(event_count) ORDER BY (window_start, event_type)
          PARTITION BY toYYYYMM(window_start)`,
      });
      await ch.command({
        query: `CREATE MATERIALIZED VIEW logs.analytics_minutely
          TO logs.analytics_minutely_agg AS
          SELECT toStartOfMinute(toDateTime(ts / 1000)) AS window_start, event_type,
                 count() AS event_count
          FROM logs.analytics_events GROUP BY window_start, event_type`,
      });
    }

    async function insertEvents(
      count: number,
      prefix: string,
      tenantId?: string,
    ): Promise<void> {
      const ts = Date.UTC(2026, 0, 1);
      await ch.insert({
        table: 'logs.analytics_events',
        values: Array.from({ length: count }, (_, i) => ({
          ...(tenantId ? { tenant_id: tenantId } : {}),
          event_id: `${prefix}-${i}`,
          event_type: 'page_view',
          user_id: 'u1',
          payload: '{}',
          ts: ts + i,
        })),
        format: 'JSONEachRow',
      });
    }

    it('gives pre-tenancy rows the default tenant', async () => {
      // Arrange
      await createPreTenancySchema();
      await insertEvents(3, 'old');

      // Act
      runFile(join(MIGRATIONS, '001-add-tenant-id.sql'));

      // Assert
      expect(await countsByTenant('logs.analytics_events')).toEqual({
        default: 3,
      });
    });

    it('re-running rewrites no tenant, drops no row and keeps the view', async () => {
      // Arrange: migrated once, then tenant-aware writers added rows
      await createPreTenancySchema();
      await insertEvents(3, 'old');
      runFile(join(MIGRATIONS, '001-add-tenant-id.sql'));
      await insertEvents(4, 'acme', 'acme');
      await insertEvents(2, 'globex', 'globex');

      // Act
      runFile(join(MIGRATIONS, '001-add-tenant-id.sql'));
      runFile(join(MIGRATIONS, '001-add-tenant-id.sql'));

      // Assert
      expect(await countsByTenant('logs.analytics_events')).toEqual({
        default: 3,
        acme: 4,
        globex: 2,
      });
      expect(await tableExists('analytics_minutely')).toBe(true);
      expect(await tableExists('analytics_events_new')).toBe(false);
    });

    it('feeds 002, which copies every tenant into the deduplicating tables', async () => {
      // Arrange
      await createPreTenancySchema();
      await insertEvents(3, 'old');
      runFile(join(MIGRATIONS, '001-add-tenant-id.sql'));
      await insertEvents(4, 'acme', 'acme');

      // Act: 002 twice, as its rollout runs it
      runFile(join(MIGRATIONS, '002-dedup-by-event-id.sql'));
      runFile(join(MIGRATIONS, '002-dedup-by-event-id.sql'));

      // Assert
      expect(await countsByTenant('logs.analytics_events_v2 FINAL')).toEqual({
        default: 3,
        acme: 4,
      });
      const minutely = await rows<{ tenant_id: string; n: string }>(
        `SELECT tenant_id, uniqExactMerge(events) AS n
         FROM logs.analytics_minutely_v2_agg GROUP BY tenant_id ORDER BY tenant_id`,
      );
      expect(minutely).toEqual([
        { tenant_id: 'acme', n: '4' },
        { tenant_id: 'default', n: '3' },
      ]);
    });

    it('changes nothing on an install created from the current init scripts', async () => {
      // Arrange
      runFile(join(INIT, 'init-analytics.sql'));
      await ch.insert({
        table: 'logs.analytics_events_v2',
        values: [
          {
            tenant_id: 'acme',
            event_id: 'e1',
            event_type: 'page_view',
            user_id: 'u1',
            payload: '{}',
            ts: Date.UTC(2026, 0, 1),
          },
        ],
        format: 'JSONEachRow',
      });

      // Act: the only table it touches does not exist, so it stops there
      expect(() => runFile(join(MIGRATIONS, '001-add-tenant-id.sql'))).toThrow(
        /UNKNOWN_TABLE/,
      );

      // Assert
      expect(await countsByTenant('logs.analytics_events_v2')).toEqual({
        acme: 1,
      });
      expect(await tableExists('analytics_events')).toBe(false);
    });
  });

  describe('003-retention', () => {
    async function ttlOf(table: string): Promise<string> {
      const list = await rows<{ create: string }>(
        `SELECT create_table_query AS create FROM system.tables
         WHERE database = 'logs' AND name = '${table}'`,
      );
      return list[0].create;
    }

    it('gives tables created before it the same retention as a fresh install, and re-runs as a no-op', async () => {
      // Arrange: the *_v2 tables as 002 created them, without a TTL
      await ch.command({ query: 'CREATE DATABASE logs' });
      const legacy = (sql: string) =>
        sql
          .replace(/\n-- Retention[^\n]*\n--[^\n]*\n/g, '\n')
          .replace(/\n-- Retention[^\n]*\n/g, '\n')
          .replace(/\nTTL [^\n]*\nSETTINGS ttl_only_drop_parts = 1;/g, ';');
      for (const file of ['init-analytics.sql', 'init-tracking.sql']) {
        execFileSync(
          'docker',
          [
            'exec',
            '-i',
            container.name,
            'clickhouse-client',
            '--password',
            PASSWORD,
            '--multiquery',
          ],
          { input: legacy(readFileSync(join(INIT, file), 'utf8')) },
        );
      }
      expect(await ttlOf('analytics_events_v2')).not.toContain('TTL');
      await ch.insert({
        table: 'logs.analytics_events_v2',
        values: [
          {
            tenant_id: 'acme',
            event_id: 'e1',
            event_type: 'page_view',
            user_id: 'u1',
            payload: '{}',
            ts: Date.now(),
          },
        ],
        format: 'JSONEachRow',
      });

      // Act
      runFile(join(MIGRATIONS, '003-retention.sql'));
      runFile(join(MIGRATIONS, '003-retention.sql'));

      // Assert
      for (const table of [
        'analytics_events_v2',
        'analytics_minutely_v2_agg',
        'user_behavior_v2',
      ]) {
        const create = await ttlOf(table);
        expect(create).toMatch(/TTL .*toIntervalYear\(2\)/);
        expect(create).toContain('ttl_only_drop_parts = 1');
      }
      expect(await countsByTenant('logs.analytics_events_v2')).toEqual({
        acme: 1,
      });
    });
  });

  describe('row-policies', () => {
    const tables = [
      'analytics_events_v2',
      'analytics_minutely_v2_agg',
      'user_behavior_v2',
      'audit_log',
    ];

    it('fences every tenant table of the init scripts, and is safe to run again', async () => {
      // Arrange
      for (const file of ['analytics', 'tracking', 'audit']) {
        runFile(join(INIT, `init-${file}.sql`));
      }
      runFile(join(INIT, 'row-policies.sql'));
      runFile(join(INIT, 'row-policies.sql'));

      // Act: writes go through the policies and the materialized view
      const ts = Date.now();
      for (const tenant_id of ['acme', 'globex']) {
        await ch.insert({
          table: 'logs.analytics_events_v2',
          values: [
            { tenant_id, event_id: `e-${tenant_id}`, event_type: 'x', ts },
          ],
          format: 'JSONEachRow',
        });
      }

      // Assert
      const fenced = await rows<{ table: string }>(
        `SELECT table FROM system.row_policies
         WHERE database = 'logs' AND short_name = 'tenant_fence' ORDER BY table`,
      );
      const tenantTables = await rows<{ table: string }>(
        `SELECT table FROM system.columns
         WHERE database = 'logs' AND name = 'tenant_id'
           AND table NOT IN (SELECT name FROM system.tables
                             WHERE database = 'logs' AND engine = 'MaterializedView')
         ORDER BY table`,
      );
      expect(fenced.map((r) => r.table)).toEqual([...tables].sort());
      expect(fenced).toEqual(tenantTables);
      for (const table of tables.slice(0, 2)) {
        const visible = async (setting: string) =>
          (
            await rows<{ tenant_id: string }>(
              `SELECT DISTINCT tenant_id FROM logs.${table} ORDER BY tenant_id ${setting}`,
            )
          ).map((r) => r.tenant_id);
        expect(await visible(`SETTINGS SQL_tenant_id = 'acme'`)).toEqual([
          'acme',
        ]);
        // Backups and operators send no tenant.
        expect(await visible('')).toEqual(['acme', 'globex']);
      }
    });
  });

  describe('002-dedup-by-event-id', () => {
    it('is a no-op copy on a fresh install', async () => {
      // Arrange
      runFile(join(INIT, 'init-analytics.sql'));
      runFile(join(INIT, 'init-tracking.sql'));

      // Act
      runFile(join(MIGRATIONS, '002-dedup-by-event-id.sql'));

      // Assert
      expect(await countsByTenant('logs.analytics_events_v2')).toEqual({});
      expect(await countsByTenant('logs.user_behavior_v2')).toEqual({});
    });
  });
});
