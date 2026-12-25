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
import {
  AnalyticsLiveFeed,
  LIVE_SAMPLE_SIZE,
} from '../services/analytics-live-feed.service';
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
  const live = new AnalyticsLiveFeed(realtime);
  const processor = new AnalyticsProcessor(
    h.idempotency,
    new AnalyticsSinkService(repo, {} as EventLogRepository),
    live,
    { get: () => engine } as unknown as ConfigService,
  );
  await h.register(processor);
  const deliver = (data: unknown) => h.deliver(data, { id: 'env-1' });
  return {
    deliver,
    dedup: h.dedup,
    publishToRoles,
    subscribe: h.subscribe,
    live,
  };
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
    const { deliver, live, publishToRoles } = await start(insert);
    publishToRoles.mockRejectedValue(new Error('x'));

    await expect(deliver(body())).resolves.toBeUndefined();
    await expect(live.onModuleDestroy()).resolves.toBeUndefined();
  });

  // One push per event made a busy tenant flood every open console.
  it('pushes one digest a second, only to roles that may read analytics', async () => {
    jest.useFakeTimers({ now: 10_400 });
    const { deliver, publishToRoles } = await start(
      jest.fn().mockResolvedValue(undefined),
    );
    const events = LIVE_SAMPLE_SIZE + 5;

    for (let i = 0; i < events; i += 1) await deliver(body(`e${i}`));
    await deliver(body('e0')); // redelivered: counted once
    await deliver({ ...body('last'), eventType: 'error' });
    expect(publishToRoles).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(600);

    expect(publishToRoles).toHaveBeenCalledTimes(1);
    const [tenant, roles, { case: kind, value }] = publishToRoles.mock
      .calls[0] as [
      string,
      string[],
      {
        case: string;
        value: {
          startTime: { seconds: bigint };
          counts: Record<string, number>;
          sample: { eventId: string }[];
        };
      },
    ];
    expect([tenant, roles, kind]).toEqual([
      TENANT,
      ['admin', 'editor', 'viewer'],
      'analyticsDigest',
    ]);
    expect(value.startTime.seconds).toBe(10n);
    expect(value.counts).toEqual({ page_view: events, error: 1 });
    expect(value.sample).toHaveLength(LIVE_SAMPLE_SIZE);
    expect(value.sample.at(-1)?.eventId).toBe('last');

    await jest.advanceTimersByTimeAsync(5_000);
    expect(publishToRoles).toHaveBeenCalledTimes(1); // nothing new, nothing sent
    jest.useRealTimers();
  });
});
