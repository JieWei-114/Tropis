import { createClient, type ClickHouseClient } from '@clickhouse/client';
import { clickhouseMigrations } from '../../src/infrastructure/migrations/adapters/clickhouse-migrations';
import type { MigrationStore } from '../../src/infrastructure/migrations/migrations';
import { describeWithDocker } from '../support/docker';
import {
  readyOrStop,
  startContainer,
  waitUntil,
  type StartedContainer,
} from '../support/containers';

jest.setTimeout(240_000);

const PASSWORD = 'migrations';

/**
 * The ClickHouse migrations as a deploy runs them: on an empty server, on an
 * install from before multi-tenancy, and again after a crash that came before
 * the record. None may rewrite a tenant or lose a row.
 */
describeWithDocker('ClickHouse migrations')('ClickHouse migrations', () => {
  let container: StartedContainer;
  let ch: ClickHouseClient;

  let store: MigrationStore;
  const up = (...confirmed: string[]) =>
    store.up({ log: () => undefined, confirmed });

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

  async function definition(table: string): Promise<string> {
    const list = await rows<{ create: string }>(
      `SELECT create_table_query AS create FROM system.tables
       WHERE database = 'logs' AND name = '${table}'`,
    );
    return list[0].create;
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

  async function open(): Promise<void> {
    store = await clickhouseMigrations({
      url: `http://${container.host}:${container.port(8123)}`,
      username: 'default',
      password: PASSWORD,
    });
  }
  afterEach(() => store.close());

  const event = (tenant_id: string, event_id: string) => ({
    tenant_id,
    event_id,
    event_type: 'page_view',
    user_id: 'u1',
    payload: '{}',
    ts: Date.now(),
  });

  // Reproduces the gap: asking for the status made the database and the table.
  it('tells the status of an empty server without changing it', async () => {
    await open();
    const { applied, pending } = await store.status();
    expect(applied).toEqual([]);
    expect(pending.length).toBeGreaterThan(0);
    expect(
      await rows(`SELECT name FROM system.databases WHERE name = 'logs'`),
    ).toEqual([]);
  });

  it('sets up an empty server, with every tenant table fenced', async () => {
    // Arrange
    await open();

    // Act
    await up();

    // Assert
    expect(await store.status()).toMatchObject({ pending: [], byHand: [] });
    expect(await definition('analytics_events_v2')).toContain(
      'toIntervalYear(2)',
    );
    expect(await definition('user_behavior_v2')).toContain(
      'toIntervalMonth(13)',
    );
    const fenced = await rows(
      `SELECT table FROM system.row_policies
       WHERE database = 'logs' AND short_name = 'tenant_fence' ORDER BY table`,
    );
    const tenantTables = await rows(
      `SELECT table FROM system.columns
       WHERE database = 'logs' AND name = 'tenant_id'
         AND table NOT IN (SELECT name FROM system.tables
                           WHERE database = 'logs' AND engine = 'MaterializedView')
       ORDER BY table`,
    );
    expect(fenced).toEqual(tenantTables);

    await ch.insert({
      table: 'logs.analytics_events_v2',
      values: [event('acme', 'a'), event('globex', 'g')],
      format: 'JSONEachRow',
    });
    for (const table of ['analytics_events_v2', 'analytics_minutely_v2_agg']) {
      const visible = (setting: string) =>
        rows(
          `SELECT DISTINCT tenant_id FROM logs.${table} ORDER BY tenant_id ${setting}`,
        );
      expect(await visible(`SETTINGS SQL_tenant_id = 'acme'`)).toEqual([
        { tenant_id: 'acme' },
      ]);
      // Backups and operators send no tenant.
      expect(await visible('')).toHaveLength(2);
    }
  });

  it('brings an install from before tenancy up to date, and leaves deleting to an operator', async () => {
    // Arrange
    await ch.command({ query: 'CREATE DATABASE logs' });
    await ch.command({
      query: `CREATE TABLE logs.analytics_events
        (event_id String, event_type LowCardinality(String), user_id String,
         payload String, ts Int64, ingested_at DateTime DEFAULT now())
        ENGINE = MergeTree() ORDER BY (event_type, ts)
        PARTITION BY toYYYYMM(toDateTime(ts / 1000))`,
    });
    await ch.insert({
      table: 'logs.analytics_events',
      values: ['1', '2', '3'].map((id) => event('ignored', id)),
      format: 'JSONEachRow',
      clickhouse_settings: { input_format_skip_unknown_fields: 1 },
    });
    await open();

    // Act
    await up();

    // Assert
    const copied = { default: 3 };
    expect(await countsByTenant('logs.analytics_events_v2 FINAL')).toEqual(
      copied,
    );
    expect(await countsByTenant('logs.analytics_events')).toEqual(copied);
    const [{ id }] = (await store.status()).byHand;
    expect(id).toBe('0004-tracking-retention');
    expect(await up(id)).toEqual([id]);
    expect(await store.status()).toMatchObject({ pending: [], byHand: [] });
  });

  it('changes nothing when it runs again without its record', async () => {
    // Arrange
    await open();
    await up();
    await ch.insert({
      table: 'logs.analytics_events_v2',
      values: [event('acme', 'a')],
      format: 'JSONEachRow',
    });
    const before = await definition('user_behavior_v2');
    await ch.command({ query: 'TRUNCATE TABLE logs.schema_migrations' });

    // Act
    await up();

    // Assert
    expect(await countsByTenant('logs.analytics_events_v2')).toEqual({
      acme: 1,
    });
    expect(await definition('user_behavior_v2')).toBe(before);
  });
});
