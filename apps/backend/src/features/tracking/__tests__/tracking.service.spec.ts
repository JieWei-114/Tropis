import { Test } from '@nestjs/testing';
import { TrackingService } from '../services/tracking.service';
import { TrackingRepository } from '../repositories/tracking.repository';
import { MESSAGING } from '../../../infrastructure/messaging/messaging.port';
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

  beforeEach(async () => {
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
        {
          provide: CACHE,
          useValue: new CacheClient(new InMemoryCacheDriver()),
        },
      ],
    }).compile();

    service = moduleRef.get(TrackingService);
  });

  describe('ingest', () => {
    it('publishes a retried batch again: the consumer and the table drop the duplicate', async () => {
      // The ingest dedup claimed every event in Redis twice per batch (claim
      // + extend) on the hottest endpoint, for work the consumer marker and
      // the ReplacingMergeTree already do.
      await service.ingest(toTenantId('tenant-a'), batch());
      await service.ingest(toTenantId('tenant-a'), batch());

      expect(broker.publish).toHaveBeenCalledTimes(2);
    });

    it('publishes the enriched batch directly to the broker (no outbox)', async () => {
      await service.ingest(toTenantId('tenant-a'), batch());

      expect(broker.publish).toHaveBeenCalledTimes(1);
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
    // Reproduces the gap: anonymous ingest wrote into any tenant id the
    // caller named, registered or not, suspended or not.
    it('rejects an unregistered tenant', async () => {
      tenants.find.mockResolvedValue(null);
      await expect(
        service.assertAccepting(toTenantId('ghost')),
      ).rejects.toMatchObject({ code: 'TENANT_NOT_FOUND' });
    });

    it('rejects a suspended tenant', async () => {
      tenants.find.mockResolvedValue({
        id: 'tenant-a',
        name: 'A',
        status: 'suspended',
        selfSignup: false,
      });
      await expect(
        service.assertAccepting(toTenantId('tenant-a')),
      ).rejects.toMatchObject({ code: 'TENANT_INACTIVE' });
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
    it('scopes every query to the given tenant', async () => {
      // logs.user_behavior carries tenant_id; a query that does not filter on
      // it shows every tenant's traffic on the behaviour dashboard.
      await service.getInsights(toTenantId('tenant-b'), 7);

      for (const fn of [
        repo.getTopPages,
        repo.getEventsByName,
        repo.getDailyUniques,
        repo.getFunnel,
      ]) {
        expect(fn).toHaveBeenCalledWith(7, 'tenant-b');
      }
      expect(repo.getRecent).toHaveBeenCalledWith(7, 'tenant-b');
    });

    it('aggregates the four OLAP queries', async () => {
      const insights = await service.getInsights(toTenantId('tenant-a'), 7);

      expect(repo.getTopPages).toHaveBeenCalledWith(7, 'tenant-a');
      expect(repo.getEventsByName).toHaveBeenCalledWith(7, 'tenant-a');
      expect(repo.getDailyUniques).toHaveBeenCalledWith(7, 'tenant-a');
      expect(repo.getRecent).toHaveBeenCalled();
      expect(repo.getFunnel).toHaveBeenCalledWith(7, 'tenant-a');
      expect(insights).toEqual({
        topPages: [{ page: '/a', count: 3 }],
        eventsByName: [{ eventName: 'page_view', count: 3 }],
        dailyUniques: [{ day: '2026-08-11', uniques: 2 }],
        funnel: [{ step: 'page_view', users: 3 }],
        recent: [],
      });
    });

    it('falls back to the default window for non-positive days', async () => {
      await service.getInsights(toTenantId('tenant-a'), 0);
      expect(repo.getTopPages).toHaveBeenCalledWith(7, 'tenant-a');
    });

    it('serves a repeat from the cache, per tenant and window', async () => {
      await service.getInsights(toTenantId('tenant-a'), 7);
      await service.getInsights(toTenantId('tenant-a'), 7);
      await service.getInsights(toTenantId('tenant-a'), 30);
      await service.getInsights(toTenantId('tenant-b'), 7);

      expect(repo.getTopPages).toHaveBeenCalledTimes(3);
    });

    it('shares one run of the queries between concurrent dashboard loads', async () => {
      await Promise.all(
        Array.from({ length: 4 }, () =>
          service.getInsights(toTenantId('tenant-a'), 7),
        ),
      );
      expect(repo.getFunnel).toHaveBeenCalledTimes(1);
    });

    it('caches nothing when a query fails', async () => {
      repo.getFunnel.mockRejectedValueOnce(new Error('unavailable'));
      await expect(
        service.getInsights(toTenantId('tenant-a'), 7),
      ).rejects.toThrow('unavailable');
      await service.getInsights(toTenantId('tenant-a'), 7);
      expect(repo.getFunnel).toHaveBeenCalledTimes(2);
    });
  });
});
