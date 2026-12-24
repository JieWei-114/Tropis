import type { ConformanceTarget } from '../../capability/__tests__/conformance-helpers';
import type { PolicyInput, PolicyPort } from '../policy.port';

export interface PolicyConformanceTargets {
  /** A port over an engine loaded with the repository's authz policy. */
  live: ConformanceTarget<PolicyPort>;
  /** A port whose engine cannot answer. */
  broken: ConformanceTarget<PolicyPort>;
}

const ask = (
  roles: string[],
  type: string,
  action: string,
  owner?: string,
): PolicyInput => ({
  subject: { id: 'u1', tenant: 'acme', roles },
  action,
  resource: { type, ...(owner && { owner }) },
});

/**
 * Behaviour every PolicyPort adapter must share: decisions follow the
 * policy (policy/authz.rego) and say why, anything the policy does not
 * grant is denied, and an engine that cannot answer rejects with
 * SERVICE_UNAVAILABLE (retryable) instead of reporting a denial.
 */
export function describePolicyPort(
  adapter: string,
  targets: PolicyConformanceTargets,
): void {
  describe(`PolicyPort conformance: ${adapter}`, () => {
    describe('with an engine that answers', () => {
      let policy: PolicyPort;

      beforeAll(async () => {
        policy = await targets.live.make();
      });

      afterAll(async () => {
        await targets.live.teardown?.(policy);
      });

      it('reports up', async () => {
        expect((await policy.health()).status).toBe('up');
      });

      it.each([
        ['what a role is granted', ask(['admin'], 'user', 'delete')],
        ['any one of several roles', ask(['viewer', 'admin'], 'user', 'list')],
        ['the own record', ask(['member'], 'account', 'update', 'u1')],
      ])('allows %s', async (_label, input) => {
        await expect(policy.decide(input)).resolves.toEqual({
          allow: true,
          reason: 'allowed',
        });
      });

      it.each([
        ['an action the role lacks', ask(['viewer'], 'user', 'delete')],
        ['no roles', ask([], 'user', 'read')],
        ['an unknown role', ask(['root'], 'user', 'read')],
        ['an unknown resource', ask(['admin'], 'no-such-resource', 'read')],
        ['an unknown action', ask(['admin'], 'user', 'no-such-action')],
      ])('denies %s', async (_label, input) => {
        await expect(policy.decide(input)).resolves.toEqual({
          allow: false,
          reason: 'no_role_grants_it',
        });
      });

      it("denies another user's record, and one with no owner named", async () => {
        for (const owner of ['u2', undefined]) {
          await expect(
            policy.decide(ask(['member'], 'account', 'update', owner)),
          ).resolves.toEqual({ allow: false, reason: 'not_the_owner' });
        }
      });

      it('lists what the roles grant, each once and sorted', async () => {
        const subject = { id: 'u1', tenant: 'acme' };
        await expect(
          policy.permissions({ ...subject, roles: ['viewer', 'member'] }),
        ).resolves.toEqual([
          'account:read',
          'account:update',
          'analytics:read',
          'avatar:read',
          'avatar:update',
          'realtime:subscribe',
        ]);
        await expect(
          policy.permissions({ ...subject, roles: [] }),
        ).resolves.toEqual([]);
      });

      it('answers concurrent questions independently', async () => {
        const answers = await Promise.all(
          Array.from({ length: 50 }, (_, i) =>
            policy.decide(ask([i % 2 ? 'admin' : 'viewer'], 'user', 'delete')),
          ),
        );
        expect(answers.map((a) => a.allow)).toEqual(
          Array.from({ length: 50 }, (_, i) => i % 2 === 1),
        );
      });
    });

    describe('with an engine that cannot answer', () => {
      let policy: PolicyPort;

      beforeAll(async () => {
        policy = await targets.broken.make();
      });

      afterAll(async () => {
        await targets.broken.teardown?.(policy);
      });

      it('reports down', async () => {
        expect((await policy.health()).status).toBe('down');
      });

      it('rejects with SERVICE_UNAVAILABLE instead of denying', async () => {
        await expect(
          policy.decide(ask(['admin'], 'user', 'read')),
        ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
        await expect(
          policy.permissions({ id: 'u1', tenant: 'acme', roles: ['admin'] }),
        ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
      });
    });
  });
}
