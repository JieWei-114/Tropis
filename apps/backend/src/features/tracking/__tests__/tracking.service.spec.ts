import { Test } from '@nestjs/testing';
import { TrackingService } from '../services/tracking.service';
import { TrackingRepository } from '../repositories/tracking.repository';
import { MESSAGING } from '../../../infrastructure/messaging/messaging.port';
import { flagsWithout } from '../../../infrastructure/flags/__tests__/flags-with';
import { FLAGS } from '../../../infrastructure/flags/flags.port';
import { toTenantId } from '../../../kernel/keyspace';
import { CACHE } from '../../../infrastructure/cache/cache.port';
import { CacheClient } from '../../../infrastructure/cache/cache.client';
import { InMemoryCacheDriver } from '../../../infrastructure/cache/__tests__/in-memory-cache.driver';
import { TENANT_DIRECTORY } from '../../../kernel/tenant/tenant-directory.port';
import { TrackBatchDto } from '../dto/track-event.dto';

const batch = (): TrackBatchDto => ({
  events: [
    {
      eventId: 'evt-1',
      eventName: 'page_view',
      anonymousId: 'anon-1',
      userId: 'user-1',
      sessionId: 'sess-1',
      page: '/behavior',
      referrer: '',
      userAgent: 'jest',
      screen: '100x100',
      props: { path: '/behavior' },
      timestamp: 1735689600000,
    },
  ],
});

describe('TrackingService', () => {
  let service: TrackingService;
  let broker: { publish: jest.Mock };
  let repo: {
    getTopPages: jest.Mock;
    getEventsByName: jest.Mock;
    getDailyUniques: jest.Mock;
    getRecent: jest.Mock;
    getFunnel: jest.Mock;
  };

  let tenants: { find: jest.Mock };
  let flags: { isOn: jest.Mock };

  beforeEach(async () => {
    flags = { isOn: jest.fn(flagsWithout().isOn) };
    tenants = {
      find: jest.fn().mockResolvedValue({
        id: 'tenant-a',
        name: 'A',
        status: 'active',
        selfSignup: false,
      }),
    };
    broker = { publish: jest.fn().mockResolvedValue(undefined) };
    repo = {
      getTopPages: jest.fn().mockResolvedValue([{ page: '/a', count: 3 }]),
      getEventsByName: jest
        .fn()
        .mockResolvedValue([{ eventName: 'page_view', count: 3 }]),
      getDailyUniques: jest
        .fn()
        .mockResolvedValue([{ day: '2026-08-11', uniques: 2 }]),
      getRecent: jest.fn().mockResolvedValue([]),
      getFunnel: jest.fn().mockResolvedValue([{ step: 'page_view', users: 3 }]),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        TrackingService,
        { provide: TrackingRepository, useValue: repo },
        { provide: MESSAGING, useValue: broker },
        { provide: TENANT_DIRECTORY, useValue: tenants },
        { provide: FLAGS, useValue: flags },
        {
          provide: CACHE,
          useValue: new CacheClient(new InMemoryCacheDriver()),
        },
      ],
    }).compile();

    service = moduleRef.get(TrackingService);
  });

  describe('ingest', () => {
    // The ingest dedup claimed every event in Redis twice per batch (claim +
    // extend) on the hottest endpoint, for work the consumer marker and the
    // ReplacingMergeTree already do.
    it('publishes every batch, retries included, enriched and straight to the broker', async () => {
      await service.ingest(toTenantId('tenant-a'), batch());
      await service.ingest(toTenantId('tenant-a'), batch());

      expect(broker.publish).toHaveBeenCalledTimes(2);
      const [tenant, topic, payload, options] = broker.publish.mock
        .calls[0] as [
        string,
        string,
        { events: Record<string, unknown>[] },
        unknown,
      ];
      expect(topic).toBe('tracking-events');
      expect(tenant).toBe('tenant-a');
      expect(options).toEqual({ event: { type: 'tracking.batch.received' } });
      expect(payload.events).toHaveLength(1);
      expect(payload.events[0]).toMatchObject({
        eventId: 'evt-1',
        eventName: 'page_view',
        anonymousId: 'anon-1',
        tenantId: 'tenant-a',
      });
      expect(typeof payload.events[0].receivedAt).toBe('number'); // server enrichment
    });

    it('answers SERVICE_UNAVAILABLE when the broker is down, so the tracker retries', async () => {
      // The 202 used to go out before the publish, so a failed publish was
      // silent loss and in-flight publishes died with the process.
      broker.publish.mockRejectedValue(new Error('broker down'));
      await expect(
        service.ingest(toTenantId('tenant-a'), batch()),
      ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    });
  });

  describe('assertAccepting', () => {
    it('refuses events while ingest is switched off', async () => {
      flags.isOn.mockImplementation(flagsWithout('tracking-ingest').isOn);
      await expect(
        service.assertAccepting(toTenantId('tenant-a')),
      ).rejects.toMatchObject({ code: 'FEATURE_OFF' });
    });

    // Reproduces the gap: anonymous ingest wrote into any tenant id the
    // caller named, registered or not, suspended or not.
    it.each([
      ['an unregistered tenant', null, 'TENANT_NOT_FOUND'],
      ['a suspended tenant', { status: 'suspended' }, 'TENANT_INACTIVE'],
    ])('rejects %s', async (_what, record, code) => {
      tenants.find.mockResolvedValue(record);
      await expect(
        service.assertAccepting(toTenantId('ghost')),
      ).rejects.toMatchObject({ code });
    });

    it('accepts an active tenant', async () => {
      await expect(
        service.assertAccepting(toTenantId('tenant-a')),
      ).resolves.toBeUndefined();
    });

    it('answers SERVICE_UNAVAILABLE when the directory cannot be read', async () => {
      tenants.find.mockRejectedValue(new Error('mongo down'));
      await expect(
        service.assertAccepting(toTenantId('tenant-a')),
      ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    });
  });

  describe('getInsights', () => {
    // logs.user_behavior_v2 carries tenant_id; a query that does not filter on it
    // shows every tenant's traffic on the behaviour dashboard.
    it('runs every query for the given tenant, over 7 days unless a positive window is asked', async () => {
      const insights = await service.getInsights(toTenantId('tenant-b'), 0);

      for (const fn of [
        repo.getTopPages,
        repo.getEventsByName,
        repo.getDailyUniques,
        repo.getRecent,
        repo.getFunnel,
      ]) {
        expect(fn).toHaveBeenCalledWith(7, 'tenant-b');
      }
      expect(insights).toEqual({
        topPages: [{ page: '/a', count: 3 }],
        eventsByName: [{ eventName: 'page_view', count: 3 }],
        dailyUniques: [{ day: '2026-08-11', uniques: 2 }],
        funnel: [{ step: 'page_view', users: 3 }],
        recent: [],
      });
    });

    it('serves a repeat from the cache, per tenant and window', async () => {
      await service.getInsights(toTenantId('tenant-a'), 7);
      await service.getInsights(toTenantId('tenant-a'), 7);
      await service.getInsights(toTenantId('tenant-a'), 30);
      await service.getInsights(toTenantId('tenant-b'), 7);

      expect(repo.getTopPages).toHaveBeenCalledTimes(3);
    });
  });

  // Reproduces the gap: an event dated 2099 led every "recent" list until then.
  it('takes the arrival time for an event from the far future', async () => {
    const now = Date.now();
    const [event] = batch().events;
    const at = async (timestamp: number) => {
      broker.publish.mockClear();
      await service.ingest(toTenantId('tenant-a'), {
        events: [{ ...event, timestamp }],
      });
      const [, , data] = broker.publish.mock.calls[0] as [
        unknown,
        unknown,
        { events: { timestamp: unknown }[] },
      ];
      return Number(data.events[0].timestamp);
    };
    expect(await at(Date.UTC(2099, 0))).toBeLessThan(now + 60_000);
    expect(await at(now + 3_600_000)).toBe(now + 3_600_000);
  });
});
