import { createClient, type ClickHouseClient } from '@clickhouse/client';
import { clickhouseMigrations } from '../../src/infrastructure/migrations/adapters/clickhouse-migrations';
import {
  readyOrStop,
  startContainer,
  waitUntil,
  type StartedContainer,
} from './containers';

const PASSWORD = 'integration';

/**
 * A ClickHouse with every migration applied, and a client signed in as the
 * backend is in production: an account with the role `tropis_backend` and
 * nothing else. A statement that role may not run fails the test.
 */
export async function startMigratedClickHouse(label: string): Promise<{
  container: StartedContainer;
  ch: ClickHouseClient;
}> {
  const container = startContainer({
    image: 'clickhouse/clickhouse-server:24',
    label,
    ports: [8123],
    env: {
      CLICKHOUSE_PASSWORD: PASSWORD,
      CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT: '1',
    },
  });
  const url = `http://${container.host}:${container.port(8123)}`;
  const admin = createClient({ url, username: 'default', password: PASSWORD });
  try {
    await readyOrStop(container, () =>
      waitUntil(
        'clickhouse',
        async () => {
          await admin.command({ query: 'SELECT 1' });
          return true;
        },
        120_000,
        container,
      ),
    );
    const store = clickhouseMigrations({
      url,
      username: 'default',
      password: PASSWORD,
    });
    try {
      await store.up({ log: () => undefined });
    } finally {
      await store.close();
    }
    await admin.command({
      query: `CREATE USER tropis_app IDENTIFIED BY '${PASSWORD}' DEFAULT ROLE tropis_backend`,
    });
  } finally {
    await admin.close();
  }
  return {
    container,
    ch: createClient({ url, username: 'tropis_app', password: PASSWORD }),
  };
}
