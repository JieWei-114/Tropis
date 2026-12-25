import { createClient, type ClickHouseClient } from '@clickhouse/client';
import { readFileSync } from 'fs';
import { join } from 'path';
import { ClickHouseOlapDriver } from '../../src/infrastructure/olap/adapters/clickhouse/clickhouse-olap.driver';
import { OlapClient } from '../../src/infrastructure/olap/olap.client';
import { WorkInProgressError } from '../../src/infrastructure/capability';
import { toTenantId } from '../../src/kernel/keyspace';
import { describeOlapPort } from '../../src/infrastructure/olap/__tests__/olap.conformance';
import { describeWithDocker } from '../support/docker';
import {
  readyOrStop,
  startContainer,
  waitUntil,
  type StartedContainer,
} from '../support/containers';

jest.setTimeout(240_000);

const TABLE = 'conformance_rows';
const MISORDERED_TABLE = 'conformance_rows_misordered';

/** The shipped policy, on another table. */
function tenantFence(table: string): string {
  const [first] =
    /CREATE ROW POLICY[^;]*/.exec(
      readFileSync(
        join(
          __dirname,
          '../../src/infrastructure/olap/migrations/clickhouse/0006-tenant-row-policies.sql',
        ),
        'utf8',
      ),
    ) ?? [];
  if (!first) throw new Error('0006-tenant-row-policies.sql creates no policy');
  return first.replace(/ON logs\.\w+/, `ON ${table}`);
}

describeWithDocker('OLAP conformance (clickhouse)')(
  'OLAP conformance (clickhouse)',
  () => {
    let container: StartedContainer;
    let ch: ClickHouseClient;
    let olap: OlapClient;

    beforeAll(async () => {
      container = startContainer({
        image: 'clickhouse/clickhouse-server:24',
        label: 'clickhouse',
        ports: [8123],
        env: {
          CLICKHOUSE_PASSWORD: 'conformance',
          // As in compose: lets the user create row policies.
          CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT: '1',
        },
      });
      ch = createClient({
        url: `http://${container.host}:${container.port(8123)}`,
        username: 'default',
        password: 'conformance',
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
      await ch.command({
        query: `CREATE TABLE ${TABLE} (tenant_id String, id String, n Int64)
                ENGINE = MergeTree ORDER BY (tenant_id, id)`,
      });
      await ch.command({
        query: `CREATE TABLE ${MISORDERED_TABLE} (tenant_id String, id String, n Int64)
                ENGINE = MergeTree ORDER BY (id, tenant_id)`,
      });
      await ch.command({ query: tenantFence(TABLE) });
      olap = new OlapClient(new ClickHouseOlapDriver({} as never, ch));
    });

    afterAll(async () => {
      await ch?.close();
      await container?.stop();
    });

    describeOlapPort('clickhouse', {
      make: () => olap,
      table: TABLE,
      misorderedTable: MISORDERED_TABLE,
    });

    // Every retry of a deletion longer than its caller waits submitted another.
    it('submits a long deletion once, and is done only when the rows are gone', async () => {
      const slow = 'slow_deletion';
      const T = toTenantId('acme');
      const rows = async (query: string) =>
        (await ch.query({ query, format: 'JSONEachRow' })).json<{
          n: number;
        }>();
      await ch.command({
        query: `CREATE TABLE ${slow} (tenant_id String, id String)
                ENGINE = MergeTree ORDER BY (tenant_id, id)`,
      });
      await olap.insert(T, slow, [{ id: 'gone' }, { id: 'kept' }]);
      const erase = () =>
        olap.deleteRows(T, slow, 'id = {id:String}', { id: 'gone' }, 'u1');

      await ch.command({ query: `SYSTEM STOP MERGES ${slow}` });
      await expect(erase()).rejects.toBeInstanceOf(WorkInProgressError);
      await expect(erase()).rejects.toBeInstanceOf(WorkInProgressError);
      await ch.command({ query: `SYSTEM START MERGES ${slow}` });
      await erase();

      expect(
        await rows(
          `SELECT toUInt32(count()) AS n FROM system.mutations WHERE table = '${slow}'`,
        ),
      ).toEqual([{ n: 1 }]);
      expect(await rows(`SELECT id FROM ${slow}`)).toEqual([{ id: 'kept' }]);
    });
  },
);
