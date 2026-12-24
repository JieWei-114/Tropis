import { toTenantId } from '../../../kernel/keyspace';
import { AppError } from '../../../kernel/errors';
import { capabilityUp } from '../../../infrastructure/capability';
import { GraphClient } from '../../../infrastructure/graph/graph.client';
import type {
  GraphDriver,
  GraphParams,
} from '../../../infrastructure/graph/graph.port';
import { MembershipGraphService } from '../services/membership-graph.service';

class RecordingDriver implements GraphDriver {
  readonly calls: { cypher: string; params: GraphParams }[] = [];
  result: Record<string, unknown>[] = [{ merged: 1 }];
  run(_mode: 'read' | 'write', cypher: string, params: GraphParams) {
    this.calls.push({ cypher, params });
    return Promise.resolve(this.result);
  }
  health() {
    return Promise.resolve(capabilityUp('recording'));
  }
  close() {
    return Promise.resolve();
  }
}

describe('MembershipGraphService', () => {
  const tenant = toTenantId('acme');
  let driver: RecordingDriver;
  let service: MembershipGraphService;

  beforeEach(() => {
    driver = new RecordingDriver();
    service = new MembershipGraphService(new GraphClient(driver));
  });

  // Reproduces the gap: the check and the five writes were separate
  // transactions, so a failure part way left a partial membership.
  it('records user, tenant, membership and invitation in one tenant-scoped query', async () => {
    driver.result = [{ merged: 1 }];
    await expect(
      service.recordMember(tenant, { userId: 'u2', invitedBy: 'u1' }),
    ).resolves.toBe(true);
    expect(driver.calls).toHaveLength(1);
    const [call] = driver.calls;
    expect(call.params).toMatchObject({ tenantId: 'acme' });
    expect(Object.values(call.params)).toEqual(
      expect.arrayContaining(['u2', 'u1']),
    );
    expect(call.cypher).toContain('MEMBER_OF');
    expect(call.cypher).toContain('INVITED');
    expect(call.cypher).toContain('removed, false) = false');
  });

  it('reports a removed member as not recorded', async () => {
    driver.result = [{ merged: 0 }];
    await expect(
      service.recordMember(tenant, { userId: 'u2', invitedBy: 'u1' }),
    ).resolves.toBe(false);
  });

  it('ignores a self-invitation', async () => {
    driver.result = [{ merged: 1 }];
    await service.recordMember(tenant, { userId: 'u1', invitedBy: 'u1' });
    expect(driver.calls[0].cypher).not.toContain('INVITED');
  });

  it('declares (tenantId, id) unique for both labels it merges', async () => {
    await service.ensureSchema();
    expect(driver.calls.map((c) => c.cypher)).toEqual([
      expect.stringMatching(
        /CREATE CONSTRAINT `Tenant_tenant_id` IF NOT EXISTS[\s\S]*REQUIRE \(n\.tenantId, n\.id\) IS UNIQUE/,
      ),
      expect.stringMatching(/FOR \(n:`User`\)/),
    ]);
  });

  it('bounds the invitation walk and returns the nearest inviter first', async () => {
    driver.result = [{ ids: ['u2', 'u1'] }];
    await expect(service.invitationChain(tenant, 'u3', 3)).resolves.toEqual([
      'u2',
      'u1',
    ]);
    expect(driver.calls[0].cypher).toContain('[:`INVITED`*1..3]');
    await expect(service.invitationChain(tenant, 'u3', 0)).rejects.toThrow(
      AppError,
    );
    await expect(service.invitationChain(tenant, 'u3', 11)).rejects.toThrow(
      AppError,
    );
  });

  it('validates the member page', async () => {
    driver.result = [{ id: 'a' }, { id: 'b' }];
    await expect(service.membersOf(tenant, { limit: 2 })).resolves.toEqual([
      'a',
      'b',
    ]);
    await expect(service.membersOf(tenant, { limit: 0 })).rejects.toThrow(
      AppError,
    );
  });

  // Reproduces the gap: removing a user the graph had not seen yet matched
  // nothing, so a later identity.user.created recorded the deleted user.
  it('leaves a tombstone when the removal arrives before the user', async () => {
    await service.removeMember(tenant, 'late');
    expect(driver.calls[0].cypher).toMatch(/^\s*MERGE \(n:`User`/);
    expect(driver.calls[0].cypher).toContain('n.removed = true');
  });
});
