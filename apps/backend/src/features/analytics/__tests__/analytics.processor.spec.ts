import type { ConfigService } from '@nestjs/config';
import { AppError } from '../../../kernel/errors/app-error';
import { toTenantId } from '../../../kernel/keyspace';
import { consumerHarness } from '../../../infrastructure/messaging/__tests__/consumer-harness';
import type { OlapPort } from '../../../infrastructure/olap/olap.port';
import type { RealtimePort } from '../../../infrastructure/realtime/realtime.port';
import { ANALYTICS_EVENT_SEEN } from '../constants/analytics.constants';
import { AnalyticsProcessor } from '../processors/analytics.processor';
import { AnalyticsRepository } from '../repositories/analytics.repository';
import type { EventLogRepository } from '../repositories/event-log.repository';
import { AnalyticsSinkService } from '../services/analytics-sink.service';

const TENANT = toTenantId('acme');
const body = (eventId = 'e1') => ({
  eventId,
  eventType: 'page_view',
  userId: 'u1',
  timestamp: 1,
});

async function start(olapInsert: jest.Mock, engine = 'node') {
  const h = consumerHarness();
  const publishToRoles = jest.fn().mockResolvedValue(undefined);
  const realtime = { publishToRoles } as unknown as RealtimePort;
  const repo = new AnalyticsRepository({
    insert: olapInsert,
  } as unknown as OlapPort);
  const processor = new AnalyticsProcessor(
    h.idempotency,
    new AnalyticsSinkService(repo, {} as EventLogRepository, realtime),
    { get: () => engine } as unknown as ConfigService,
  );
  await h.register(processor);
  const deliver = (data: unknown) => h.deliver(data, { id: 'env-1' });
  return { deliver, dedup: h.dedup, publishToRoles, subscribe: h.subscribe };
}

describe('AnalyticsProcessor', () => {
  // Two writers of one table would double the work of a cutover for good.
  it('leaves the table to the other engine when it is the writer', async () => {
    const { subscribe } = await start(jest.fn(), 'flink');
    expect(subscribe).not.toHaveBeenCalled();
  });

  it('nacks (rejects) when OLAP is down and releases the claim so a redelivery is written', async () => {
    const insert = jest
      .fn()
      .mockRejectedValueOnce(new Error('olap down'))
      .mockResolvedValueOnce(undefined);
    const { deliver, dedup } = await start(insert);

    const err = await deliver(body()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('SERVICE_UNAVAILABLE');
    expect(dedup.keys.size).toBe(0);

    await expect(deliver(body())).resolves.toBeUndefined();
    expect(insert).toHaveBeenCalledTimes(2);
    expect(dedup.extendMany).toHaveBeenCalledWith(
      [ANALYTICS_EVENT_SEEN.global('e1')],
      24 * 60 * 60,
      expect.any(String),
    );
  });

  it('writes a redelivered event once, deduplicated on its event id', async () => {
    const insert = jest.fn().mockResolvedValue(undefined);
    const { deliver } = await start(insert);

    await deliver(body('e1'));
    await deliver(body('e1'));
    await deliver(body('e2'));

    expect(insert).toHaveBeenCalledTimes(2);
  });

  it('keeps the event stored when the live push fails', async () => {
    const insert = jest.fn().mockResolvedValue(undefined);
    const { deliver, publishToRoles } = await start(insert);
    publishToRoles.mockRejectedValue(new Error('x'));

    await expect(deliver(body())).resolves.toBeUndefined();
  });

  it('pushes the live feed only to roles that may read analytics', async () => {
    const insert = jest.fn().mockResolvedValue(undefined);
    const { deliver, publishToRoles } = await start(insert);

    await deliver(body());

    expect(publishToRoles).toHaveBeenCalledWith(
      TENANT,
      ['admin', 'editor', 'viewer'],
      expect.objectContaining({ case: 'analyticsEvent' }),
    );
  });
});
