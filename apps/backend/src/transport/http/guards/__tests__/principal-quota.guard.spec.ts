import type { ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InMemoryRateLimitAdapter } from '../../../../infrastructure/ratelimit/__tests__/in-memory-ratelimit.adapter';
import { PrincipalQuotaGuard } from '../principal-quota.guard';

const config = new ConfigService({
  RATE_LIMIT_TTL_MS: 60_000,
  RATE_LIMIT_DEFAULT: 2,
  RATE_LIMIT_TENANT: 3,
});

const as = (user?: { tenantId: string; userId: string }) =>
  ({
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  }) as unknown as ExecutionContext;

describe('PrincipalQuotaGuard', () => {
  it('limits one user, then the whole tenant, and leaves other tenants alone', async () => {
    const guard = new PrincipalQuotaGuard(
      new InMemoryRateLimitAdapter(),
      config,
    );
    const ada = as({ tenantId: 'acme', userId: 'ada' });
    const bob = as({ tenantId: 'acme', userId: 'bob' });

    await guard.canActivate(ada);
    await guard.canActivate(ada);
    await expect(guard.canActivate(ada)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
    // Reproduces the gap: Ada's refused calls used up what is left for Bob.
    await expect(guard.canActivate(bob)).resolves.toBe(true);
    await expect(guard.canActivate(bob)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      metadata: { retryAfterSeconds: '60' },
    });
    await expect(
      guard.canActivate(as({ tenantId: 'globex', userId: 'ada' })),
    ).resolves.toBe(true);
  });

  it('does not count an anonymous call, whose tenant is only a claim', async () => {
    const store = new InMemoryRateLimitAdapter();
    const hit = jest.spyOn(store, 'hit');

    await new PrincipalQuotaGuard(store, config).canActivate(as());

    expect(hit).not.toHaveBeenCalled();
  });
});
