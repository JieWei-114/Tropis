import { Test, TestingModule } from '@nestjs/testing';
import { ANALYTICS_EVENT_TYPES } from '@tropis/shared';
import { DOCUMENTS } from '../../../infrastructure/documents/documents.port';
import { AnalyticsService } from '../services/analytics.service';
import { EventLogRepository } from '../repositories/event-log.repository';
import { AnalyticsRepository } from '../repositories/analytics.repository';
import { OutboxService } from '../../../infrastructure/outbox/outbox.service';
import { toTenantId } from '../../../kernel/keyspace';
import { CACHE } from '../../../infrastructure/cache/cache.port';
import { CacheClient } from '../../../infrastructure/cache/cache.client';
import { InMemoryCacheDriver } from '../../../infrastructure/cache/__tests__/in-memory-cache.driver';
import {
  ANALYTICS_STATS_CACHE,
  ANALYTICS_EVENT_RECORDED,
  ANALYTICS_TOPIC,
} from '../constants/analytics.constants';

const statsKey = (tenant: string) =>
  ANALYTICS_STATS_CACHE.forTenant(toTenantId(tenant));
const AnalyticsEventType = ANALYTICS_EVENT_TYPES;

const mockEvent = {
  eventId: 'evt-1',
  eventType: 'page_view',
  userId: 'user-123',
  metadata: {},
  timestamp: Date.now(),
};

describe('AnalyticsService', () => {
  let service: AnalyticsService;
  let eventLogRepo: jest.Mocked<
    Pick<EventLogRepository, 'create' | 'findAll' | 'findByIdempotencyKey'>
  >;
  let analyticsRepo: jest.Mocked<Pick<AnalyticsRepository, 'getStatsByType'>>;
  let outboxService: { write: jest.Mock };
  let cache: CacheClient;
  let cacheDel: jest.SpyInstance;
  const tx = { tx: true };
  let documents: { withTransaction: jest.Mock };

  beforeEach(async () => {
    eventLogRepo = {
      create: jest.fn().mockResolvedValue(mockEvent),
      findAll: jest.fn().mockResolvedValue([mockEvent]),
      findByIdempotencyKey: jest.fn().mockResolvedValue(null),
    };

    analyticsRepo = {
      getStatsByType: jest
        .fn()
        .mockResolvedValue([{ eventType: 'page_view', count: 5, lastSeen: 1 }]),
    };

    outboxService = { write: jest.fn().mockResolvedValue(undefined) };

    cache = new CacheClient(new InMemoryCacheDriver());
    cacheDel = jest.spyOn(cache, 'del');

    documents = {
      withTransaction: jest.fn(async (fn: (t: unknown) => Promise<unknown>) =>
        fn(tx),
      ),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AnalyticsService,
        { provide: EventLogRepository, useValue: eventLogRepo },
        { provide: AnalyticsRepository, useValue: analyticsRepo },
        { provide: OutboxService, useValue: outboxService },
        { provide: DOCUMENTS, useValue: documents },
        { provide: CACHE, useValue: cache },
      ],
    }).compile();

    service = module.get(AnalyticsService);
  });

  describe('create', () => {
    it('persists event to MongoDB inside a transaction', async () => {
      await service.create(toTenantId('tenant-a'), {
        eventType: AnalyticsEventType.PAGE_VIEW,
        userId: 'user-123',
      });

      expect(documents.withTransaction).toHaveBeenCalled();
      expect(eventLogRepo.create).toHaveBeenCalledWith(
        'tenant-a',
        expect.objectContaining({ eventType: AnalyticsEventType.PAGE_VIEW }),
        tx,
      );
    });

    it('writes an outbox entry in the same transaction', async () => {
      await service.create(toTenantId('tenant-a'), {
        eventType: AnalyticsEventType.PAGE_VIEW,
        userId: 'user-123',
      });

      expect(outboxService.write).toHaveBeenCalledWith(
        expect.objectContaining({
          topic: ANALYTICS_TOPIC,
          type: ANALYTICS_EVENT_RECORDED,
          tenantId: 'tenant-a',
          data: expect.objectContaining({
            userId: 'user-123',
            eventType: AnalyticsEventType.PAGE_VIEW,
            tenantId: 'tenant-a',
          }) as unknown,
        }),
        tx,
      );
    });

    it('does not touch the stats cache: its 30 s staleness is the contract', async () => {
      // A del after the commit both defeated the cache under traffic and
      // failed a committed write when Redis errored (the client retried and
      // recorded the event twice).
      await service.create(toTenantId('tenant-a'), {
        eventType: AnalyticsEventType.PAGE_VIEW,
        userId: 'user-123',
      });
      expect(cacheDel).not.toHaveBeenCalled();
    });

    it('stores the idempotency key with the event', async () => {
      await service.create(toTenantId('tenant-a'), {
        eventType: AnalyticsEventType.PAGE_VIEW,
        userId: 'user-123',
        idempotencyKey: 'req-1',
      });
      expect(eventLogRepo.create).toHaveBeenCalledWith(
        'tenant-a',
        expect.objectContaining({ idempotencyKey: 'req-1' }),
        tx,
      );
    });

    it('answers a repeated idempotency key with the event it recorded, writing nothing', async () => {
      // Arrange
      eventLogRepo.findByIdempotencyKey.mockResolvedValue(mockEvent as never);

      // Act
      const event = await service.create(toTenantId('tenant-a'), {
        eventType: AnalyticsEventType.PAGE_VIEW,
        userId: 'user-123',
        idempotencyKey: 'req-1',
      });

      // Assert
      expect(event.eventId).toBe('evt-1');
      expect(documents.withTransaction).not.toHaveBeenCalled();
      expect(outboxService.write).not.toHaveBeenCalled();
    });

    it('resolves a retry that lost the unique-index race to the winner', async () => {
      // Arrange: no event yet at the pre-check; the insert then hits E11000
      eventLogRepo.findByIdempotencyKey
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(mockEvent as never);
      documents.withTransaction.mockRejectedValueOnce(
        Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
      );

      // Act
      const event = await service.create(toTenantId('tenant-a'), {
        eventType: AnalyticsEventType.PAGE_VIEW,
        userId: 'user-123',
        idempotencyKey: 'req-1',
      });

      // Assert
      expect(event.eventId).toBe('evt-1');
    });

    it('rethrows a duplicate-key error of a request without a key', async () => {
      documents.withTransaction.mockRejectedValueOnce(
        Object.assign(new Error('E11000'), { code: 11000 }),
      );
      await expect(
        service.create(toTenantId('tenant-a'), {
          eventType: AnalyticsEventType.PAGE_VIEW,
          userId: 'user-123',
        }),
      ).rejects.toThrow('E11000');
    });
  });

  describe('getStats', () => {
    it('filters the OLAP query by the same tenant it caches under', async () => {
      // The cache key was already per tenant while the query was not, so one
      // tenant's cache entry held the whole cluster's counts — a cross-tenant
      // leak, not merely a wrong total. The filter and the key must agree.
      await service.getStats(toTenantId('tenant-b'));

      expect(analyticsRepo.getStatsByType).toHaveBeenCalledWith(
        expect.any(Number),
        'tenant-b',
      );
      expect(await cache.get(statsKey('tenant-b'))).toMatchObject({
        totalEvents: 5,
      });
      expect(await cache.get(statsKey('tenant-a'))).toBeUndefined();
    });

    it('never serves one tenant a cache entry written for another', async () => {
      await service.getStats(toTenantId('tenant-a'));
      await service.getStats(toTenantId('tenant-b'));

      expect(analyticsRepo.getStatsByType).toHaveBeenCalledTimes(2);
    });

    it('queries OLAP on a miss, then serves the cached stats', async () => {
      const first = await service.getStats(toTenantId('tenant-a'));
      const second = await service.getStats(toTenantId('tenant-a'));

      expect(first).toMatchObject({ totalEvents: 5, fromCache: false });
      expect(second).toMatchObject({ totalEvents: 5, fromCache: true });
      expect(analyticsRepo.getStatsByType).toHaveBeenCalledTimes(1);
    });

    it('shares one OLAP query between concurrent misses', async () => {
      await Promise.all(
        Array.from({ length: 5 }, () =>
          service.getStats(toTenantId('tenant-a')),
        ),
      );
      expect(analyticsRepo.getStatsByType).toHaveBeenCalledTimes(1);
    });

    it('keeps the cache hitting while events are written', async () => {
      await service.getStats(toTenantId('tenant-a'));
      await service.create(toTenantId('tenant-a'), {
        eventType: AnalyticsEventType.PAGE_VIEW,
        userId: 'user-123',
      });
      const after = await service.getStats(toTenantId('tenant-a'));

      expect(after.fromCache).toBe(true);
      expect(analyticsRepo.getStatsByType).toHaveBeenCalledTimes(1);
    });

    it('caches nothing when the OLAP query fails', async () => {
      analyticsRepo.getStatsByType.mockRejectedValueOnce(
        new Error('unavailable'),
      );
      await expect(service.getStats(toTenantId('tenant-a'))).rejects.toThrow(
        'unavailable',
      );
      await service.getStats(toTenantId('tenant-a'));
      expect(analyticsRepo.getStatsByType).toHaveBeenCalledTimes(2);
    });
  });

  describe('getRecent', () => {
    it('scopes the query to the requested tenant', async () => {
      await service.getRecent(toTenantId('tenant-b'));
      expect(eventLogRepo.findAll).toHaveBeenCalledWith('tenant-b', 20);
    });

    it('returns the last 20 events from MongoDB', async () => {
      const result = await service.getRecent(toTenantId('tenant-a'));
      expect(eventLogRepo.findAll).toHaveBeenCalledWith('tenant-a', 20);
      expect(result).toHaveLength(1);
    });
  });
});
