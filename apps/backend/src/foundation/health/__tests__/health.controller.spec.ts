import { HealthController } from '../controllers/health.controller';
import type {
  HealthProbesService,
  HealthReport,
} from '../services/health-probes.service';

const report = (status: HealthReport['status']): HealthReport => ({
  status,
  info: { mongo: { status: 'up' } },
  error: { clickhouse: { status: 'down', message: 'connect 10.0.0.5:8123' } },
  details: {
    mongo: { status: 'up' },
    clickhouse: { status: 'down', message: 'connect 10.0.0.5:8123' },
  },
  degraded: status === 'ok' ? ['clickhouse'] : [],
});

describe('HealthController', () => {
  const controller = (r: HealthReport) =>
    new HealthController({
      report: () => Promise.resolve(r),
    } as unknown as HealthProbesService);

  // Anyone may ask, so it must not say what the system is built from.
  it('says only that the API can serve', async () => {
    await expect(controller(report('ok')).check()).resolves.toEqual({
      status: 'ok',
    });
  });

  it('answers 503 through the error filter when a required probe is down', async () => {
    await expect(controller(report('error')).check()).rejects.toMatchObject({
      code: 'HEALTH_CHECK_FAILED',
    });
  });
});
