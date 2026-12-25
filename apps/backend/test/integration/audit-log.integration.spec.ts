/**
 * The audit log as the console reads it, against a ClickHouse built from the
 * migrations and as the account the backend signs in with: only the caller's
 * tenant, each entry once, and every one of them across pages.
 */
import type { ClickHouseClient } from '@clickhouse/client';
import { AuditReader } from '../../src/common/audit/audit-reader.service';
import { AUDIT_LOG_TABLE } from '../../src/common/audit/audit.constants';
import { ClickHouseOlapDriver } from '../../src/infrastructure/olap/adapters/clickhouse/clickhouse-olap.driver';
import { OlapClient } from '../../src/infrastructure/olap/olap.client';
import { toTenantId, type TenantId } from '../../src/kernel/keyspace';
import { runGlobal } from '../../src/kernel/tenant/tenant.context';
import { startMigratedClickHouse } from '../support/clickhouse';
import type { StartedContainer } from '../support/containers';
import { describeWithDocker } from '../support/docker';

jest.setTimeout(240_000);

describeWithDocker('Audit log')('Audit log', () => {
  const acme = toTenantId('acme');
  const globex = toTenantId('globex');
  const now = Date.now();
  const day = { from: new Date(now - 86_400_000), to: new Date(now) };
  let container: StartedContainer;
  let ch: ClickHouseClient;
  let olap: OlapClient;
  let reader: AuditReader;

  const row = (event_id: string, minutesAgo: number, more: object = {}) => ({
    event_id,
    timestamp: now - minutesAgo * 60_000,
    action: 'user.update',
    actor_user_id: 'ad-1',
    caller: '',
    resource: 'user',
    target: 'u-1',
    transport: 'connect',
    outcome: 'success',
    error: '',
    trace_id: '',
    ...more,
  });
  const ids = async (
    tenantId: TenantId,
    filter: Parameters<AuditReader['list']>[2] = {},
  ) => (await reader.list(tenantId, day, filter, 50)).map((e) => e.id);

  beforeAll(async () => {
    ({ container, ch } = await startMigratedClickHouse('clickhouse-audit'));
    olap = new OlapClient(new ClickHouseOlapDriver({} as never, ch));
    reader = new AuditReader(olap);
    for (const entry of [
      row('a', 1),
      row('b', 2, { action: 'user.delete', actor_user_id: 'ad-2' }),
      // A second one of the same moment, and one stored twice.
      row('c', 3, { outcome: 'error', error: 'NOT_FOUND' }),
      row('d', 3),
      row('d', 3),
      row('old', 3 * 24 * 60, { action: 'tenant.update' }),
    ]) {
      await olap.insert(acme, AUDIT_LOG_TABLE, [entry]);
    }
    await olap.insert(globex, AUDIT_LOG_TABLE, [
      row('g', 1, { action: 'points.grant' }),
    ]);
    await runGlobal(() =>
      olap.insertGlobal(AUDIT_LOG_TABLE, [
        { ...row('platform', 1), tenant_id: '' },
      ]),
    );
  });

  afterAll(async () => {
    await ch?.close();
    await container?.stop();
  });

  it("holds a tenant's own entries of the period, newest first, each once", async () => {
    expect(await ids(acme)).toEqual(['a', 'b', 'd', 'c']);
    expect(await ids(globex)).toEqual(['g']);
    expect(await reader.actions(acme, day)).toEqual([
      'user.delete',
      'user.update',
    ]);
    expect(await reader.actions(globex, day)).toEqual(['points.grant']);
  });

  it('filters by person, action and result', async () => {
    expect(await ids(acme, { actorUserId: 'ad-2' })).toEqual(['b']);
    expect(await ids(acme, { action: 'user.update' })).toEqual(['a', 'd', 'c']);
    expect(await ids(acme, { outcome: 'error' })).toEqual(['c']);
  });

  it('goes through all of them page by page, also between two of one moment', async () => {
    const seen: string[] = [];
    let after: { at: number; id: string } | undefined;
    for (let page = 0; page < 10; page += 1) {
      const [entry] = await reader.list(acme, day, {}, 1, after);
      if (!entry) break;
      seen.push(entry.id);
      after = { at: entry.at, id: entry.id };
    }
    expect(seen).toEqual(['a', 'b', 'd', 'c']);
  });
});
