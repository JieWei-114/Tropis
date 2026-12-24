import { toTenantId } from '../../../kernel/keyspace';
import { TrackingController } from '../controllers/tracking.controller';

const tenant = toTenantId('acme');
const batch = { events: [{}, {}] } as never;

describe.each(['track', 'trackSecure'] as const)('POST %s', (route) => {
  it('queues the batch for the tenant and counts it', async () => {
    const service = { assertAccepting: jest.fn(), ingest: jest.fn() };
    const controller = new TrackingController(
      service as never,
      { tenant } as never,
    );

    await expect(controller[route](batch)).resolves.toEqual({ accepted: 2 });
    expect(service.ingest).toHaveBeenCalledWith(tenant, batch);
  });

  it('queues nothing while tracking is switched off', async () => {
    const off = new Error('FEATURE_OFF');
    const service = {
      assertAccepting: jest.fn().mockRejectedValue(off),
      ingest: jest.fn(),
    };
    const controller = new TrackingController(
      service as never,
      { tenant } as never,
    );

    await expect(controller[route](batch)).rejects.toBe(off);
    expect(service.ingest).not.toHaveBeenCalled();
  });
});
