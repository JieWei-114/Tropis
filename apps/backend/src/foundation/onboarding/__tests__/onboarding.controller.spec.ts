import { toTenantId } from '../../../kernel/keyspace';
import type { TenantContext } from '../../../kernel/tenant/tenant.context';
import { OnboardingController } from '../controllers/onboarding.controller';
import type { OnboardingService } from '../services/onboarding.service';

describe('OnboardingController', () => {
  it("summarises the caller's own tenant", async () => {
    const summary = jest.fn().mockResolvedValue({ running: 1 });
    const controller = new OnboardingController(
      { summary } as unknown as OnboardingService,
      { tenant: toTenantId('acme') } as TenantContext,
    );
    await expect(controller.onboardingSummary()).resolves.toEqual({
      running: 1,
    });
    expect(summary).toHaveBeenCalledWith('acme');
  });
});
