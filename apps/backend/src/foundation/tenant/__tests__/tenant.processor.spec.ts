import type { ConsumedEvent } from '../../../infrastructure/messaging/event-decoder';
import type { RealtimePort } from '../../../infrastructure/realtime/realtime.port';
import { toTenantId } from '../../../kernel/keyspace';
import { TenantProcessor } from '../processors/tenant.processor';
import type { TenantDirectoryService } from '../services/tenant-directory.service';

describe('TenantProcessor', () => {
  const ACME = toTenantId('acme');
  const suspended = {
    tenantId: ACME,
    envelope: { id: 'e1', type: 'tenancy.tenant.suspended' },
  } as unknown as ConsumedEvent<unknown>;

  const setup = (status: string) => {
    const refresh = jest.fn().mockResolvedValue({ id: ACME, status });
    const disconnectTenant = jest.fn().mockResolvedValue(undefined);
    const processor = new TenantProcessor(
      { refresh } as unknown as TenantDirectoryService,
      { disconnectTenant } as unknown as RealtimePort,
    );
    return { processor, refresh, disconnectTenant };
  };

  // A client reconnects at once: with the tenant still cached as active it
  // would be let in again.
  it('drops the cached tenant before it ends the connections', async () => {
    const { processor, refresh, disconnectTenant } = setup('suspended');
    await processor.disconnect(suspended);
    expect(disconnectTenant).toHaveBeenCalledWith(ACME);
    expect(refresh.mock.invocationCallOrder[0]).toBeLessThan(
      disconnectTenant.mock.invocationCallOrder[0],
    );
  });

  it('leaves a tenant alone that is active again when the event arrives', async () => {
    const { processor, disconnectTenant } = setup('active');
    await processor.disconnect(suspended);
    expect(disconnectTenant).not.toHaveBeenCalled();
  });
});
