import { CapabilityDisabledError } from '../../../infrastructure/capability';
import type { OlapPort } from '../../../infrastructure/olap/olap.port';
import { toTenantId } from '../../../kernel/keyspace';
import { AuditReader } from '../audit-reader.service';

// What the queries find is checked on a real ClickHouse
// (test/integration/audit-log.integration.spec.ts).
describe('AuditReader', () => {
  const acme = toTenantId('acme');
  const period = { from: new Date(1_000), to: new Date(9_000) };
  const query = jest.fn();
  const reader = new AuditReader({ query } as unknown as OlapPort);

  beforeEach(() => query.mockReset());

  it('asks for one tenant, and only for the filters that are set', async () => {
    query.mockResolvedValue([{ id: 'e1', at: '5000' }]);

    const all = await reader.list(acme, period, {}, 10);
    await reader.list(
      acme,
      period,
      { actorUserId: 'u1', action: 'user.update', outcome: 'error' },
      10,
      { at: 5_000, id: 'e1' },
    );

    // ClickHouse writes an Int64 as text
    expect(all).toEqual([{ id: 'e1', at: 5_000 }]);
    const [plain, filtered] = query.mock.calls as [
      string,
      string,
      Record<string, unknown>,
    ][];
    expect([plain[0], filtered[0]]).toEqual([acme, acme]);
    expect(plain[1]).toContain('tenant_id = {tenant_id:String}');
    expect(plain[2]).toEqual({ from: 1_000, to: 9_000, limit: 10 });
    expect(filtered[2]).toEqual({
      from: 1_000,
      to: 9_000,
      limit: 10,
      action: 'user.update',
      actor: 'u1',
      outcome: 'error',
      at: 5_000,
      id: 'e1',
    });
    // a value is never written into the query
    expect(filtered[1]).not.toContain('user.update');
  });

  it('lists the names of the actions', async () => {
    query.mockResolvedValue([{ action: 'auth.login' }]);
    await expect(reader.actions(acme, period)).resolves.toEqual(['auth.login']);
  });

  it('says that a read failed instead of showing an empty log', async () => {
    query.mockRejectedValue(new Error('connect ECONNREFUSED'));
    await expect(reader.list(acme, period, {}, 10)).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
    });
  });

  it('tells a ClickHouse that is switched off from one that is down', async () => {
    const off = new CapabilityDisabledError('olap', 'query');
    query.mockRejectedValue(off);
    await expect(reader.actions(acme, period)).rejects.toBe(off);
  });
});
