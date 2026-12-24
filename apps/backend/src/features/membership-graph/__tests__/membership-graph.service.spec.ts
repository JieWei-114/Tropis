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
  let engine: RecordingDriver;
  let service: MembershipGraphService;

  beforeEach(() => {
    engine = new RecordingDriver();
    service = new MembershipGraphService(new GraphClient(engine));
  });

  // Reproduces the gap: the check and the five writes were separate
  // transactions, so a failure part way left a partial membership.
  it('records user, tenant, membership and invitation in one tenant-scoped query', async () => {
    engine.result = [{ recorded: 1 }];
    await expect(
      service.recordMember(tenant, { userId: 'u2', invitedBy: 'u1' }),
    ).resolves.toBe(true);
    expect(engine.calls).toHaveLength(1);
    const [call] = engine.calls;
    expect(call.params).toMatchObject({
      tenantId: 'acme',
      userId: 'u2',
      invitedBy: 'u1',
    });
    expect(call.cypher).toContain('MEMBER_OF');
    expect(call.cypher).toContain('INVITED');
    expect(call.cypher).toContain('coalesce(u.removed, false) = false');
  });

  it('reports a removed member as not recorded', async () => {
    engine.result = [{ recorded: 0 }];
    await expect(
      service.recordMember(tenant, { userId: 'u2', invitedBy: 'u1' }),
    ).resolves.toBe(false);
  });

  it('ignores a self-invitation', async () => {
    engine.result = [{ recorded: 1 }];
    await service.recordMember(tenant, { userId: 'u1', invitedBy: 'u1' });
    expect(engine.calls[0].params.invitedBy).toBeNull();
  });

  it('declares (tenantId, id) unique for both labels it merges', async () => {
    await service.ensureSchema();
    expect(engine.calls.map((c) => c.cypher)).toEqual([
      expect.stringMatching(
        /CREATE CONSTRAINT `Tenant_tenant_id` IF NOT EXISTS[\s\S]*REQUIRE \(n\.tenantId, n\.id\) IS UNIQUE/,
      ),
      expect.stringMatching(/FOR \(n:`User`\)/),
    ]);
  });

  it('bounds the invitation walk and returns the nearest inviter first', async () => {
    engine.result = [{ chain: ['u2', 'u1'] }];
    await expect(service.invitationChain(tenant, 'u3', 3)).resolves.toEqual([
      'u2',
      'u1',
    ]);
    expect(engine.calls[0].cypher).toContain('[:INVITED*1..3]');
    await expect(service.invitationChain(tenant, 'u3', 0)).rejects.toThrow(
      AppError,
    );
    await expect(service.invitationChain(tenant, 'u3', 11)).rejects.toThrow(
      AppError,
    );
  });

  it('validates the member page', async () => {
    engine.result = [{ userId: 'a' }, { userId: 'b' }];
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
    expect(engine.calls[0].cypher).toMatch(/^\s*MERGE \(u:User/);
    expect(engine.calls[0].cypher).toContain('u.removed = true');
  });
});
