import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  ALLOWED,
  DENIED,
  policyMock,
  shippedPolicy,
  type PolicyMock,
} from '../../../../infrastructure/policy/__tests__/policy-doubles';
import type { PolicyPort } from '../../../../infrastructure/policy/policy.port';
import { AppError } from '../../../../kernel/errors';
import { toTenantId } from '../../../../kernel/keyspace';
import { AuthorizationService } from '../authorization.service';
import { Authorize } from '../authorize.decorator';
import { AuthorizeGuard } from '../authorize.guard';

class Routes {
  @Authorize('user', 'manage_roles')
  guarded(this: void): void {}

  @Authorize('avatar', 'update', { field: 'id' })
  owned(this: void): void {}

  open(this: void): void {}
}

const user = (roles: string[], userId = 'u1') => ({
  userId,
  tenantId: toTenantId('acme'),
  roles,
});

const httpContext = (
  handler: () => void,
  principal?: ReturnType<typeof user>,
  params: Record<string, string> = {},
) =>
  ({
    getType: () => 'http',
    getHandler: () => handler,
    getClass: () => Routes,
    switchToHttp: () => ({ getRequest: () => ({ user: principal, params }) }),
  }) as unknown as ExecutionContext;

describe('AuthorizeGuard', () => {
  let policy: PolicyMock;
  let audit: { record: jest.Mock };
  const guardOver = (port: PolicyPort) =>
    new AuthorizeGuard(
      new Reflector(),
      new AuthorizationService(port, audit as never),
    );
  let guard: AuthorizeGuard;

  beforeEach(() => {
    policy = policyMock();
    audit = { record: jest.fn() };
    guard = guardOver(policy as unknown as PolicyPort);
  });

  it('passes a route without @Authorize without asking the policy', async () => {
    await expect(
      guard.canActivate(httpContext(Routes.prototype.open)),
    ).resolves.toBe(true);
    expect(policy.decide).not.toHaveBeenCalled();
  });

  it('asks the policy who, what and on whose record', async () => {
    await expect(
      guard.canActivate(
        httpContext(Routes.prototype.owned, user(['member']), { id: 'u2' }),
      ),
    ).resolves.toBe(true);
    expect(policy.decide).toHaveBeenCalledWith({
      subject: { id: 'u1', tenant: 'acme', roles: ['member'] },
      action: 'update',
      resource: { type: 'avatar', owner: 'u2' },
    });
  });

  it('answers SERVICE_UNAVAILABLE, not FORBIDDEN, when the policy cannot answer', async () => {
    policy.decide.mockRejectedValue(new AppError('SERVICE_UNAVAILABLE'));
    await expect(
      guard.canActivate(httpContext(Routes.prototype.guarded, user(['admin']))),
    ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
  });

  it('rejects a denied caller with FORBIDDEN and leaves an audit entry saying why', async () => {
    policy.decide.mockResolvedValue(DENIED);
    await expect(
      guard.canActivate(
        httpContext(Routes.prototype.guarded, user(['member'])),
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'authz.denied',
        actorUserId: 'u1',
        tenantId: 'acme',
        resource: 'user:manage_roles',
        transport: 'http',
        outcome: 'error',
        error: DENIED.reason,
      }),
    );
  });

  it('leaves no audit entry for an allowed call', async () => {
    policy.decide.mockResolvedValue(ALLOWED);
    await guard.canActivate(
      httpContext(Routes.prototype.guarded, user(['admin'])),
    );
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('rejects a protected route without a verified principal', async () => {
    await expect(
      guard.canActivate(httpContext(Routes.prototype.guarded)),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  // Took over from the ownership check UserAvatarService used to make.
  it.each([
    ['the owner', ['member'], 'u1', true],
    ['someone else', ['editor'], 'u2', false],
    ['an admin', ['admin'], 'u2', true],
  ])(
    'under the shipped rules, decides on an avatar for %s',
    async (_who, roles, owner, allowed) => {
      const call = guardOver(await shippedPolicy()).canActivate(
        httpContext(Routes.prototype.owned, user(roles), { id: owner }),
      );
      if (allowed) await expect(call).resolves.toBe(true);
      else await expect(call).rejects.toMatchObject({ code: 'FORBIDDEN' });
    },
  );
});
