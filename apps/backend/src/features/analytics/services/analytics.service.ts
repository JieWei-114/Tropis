import { Injectable, Inject } from '@nestjs/common';
import { createLogger } from '../../../kernel/observability/logger';
import {
  DOCUMENTS,
  type DocumentsPort,
} from '../../../infrastructure/documents/documents.port';
import { randomUUID } from 'crypto';
import type { TenantId } from '../../../kernel/keyspace';
import {
  CACHE,
  type CachePort,
} from '../../../infrastructure/cache/cache.port';
import { EventLogRepository } from '../repositories/event-log.repository';
import { AnalyticsRepository } from '../repositories/analytics.repository';
import { AnalyticsTransformer } from '../transformers/analytics.transformer';
import { CreateEventDto } from '../dto/create-event.dto';
import {
  EventFilter,
  EventPosition,
  IEventLog,
  IAnalyticsStats,
} from '../interfaces/analytics.interface';
import {
  ANALYTICS_EVENT_RECORDED,
  ANALYTICS_TOPIC,
  ANALYTICS_STATS_CACHE,
  ANALYTICS_CACHE_TTL_SEC,
  EVENTS_WINDOW_MS,
} from '../constants/analytics.constants';
import { OutboxService } from '../../../infrastructure/outbox/outbox.service';

/** Window of GetStats. */
const STATS_WINDOW_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class AnalyticsService {
  private readonly logger = createLogger('analytics');

  constructor(
    private readonly eventLogRepo: EventLogRepository,
    private readonly analyticsRepo: AnalyticsRepository,
    private readonly outboxService: OutboxService,
    @Inject(DOCUMENTS) private readonly documents: DocumentsPort,
    @Inject(CACHE) private readonly cache: CachePort,
  ) {}

  // ── Create ─────────────────────────────────────────────────────────
  /**
   * Saves the EventLog and its outbox row in one MongoDB transaction; the
   * outbox relay publishes it (AnalyticsProcessor → ClickHouse and the live
   * feed, or Flink). Nothing runs after the commit, so a successful write
   * never answers with an error the client would retry.
   *
   * A request with an idempotency key is recorded once per tenant: a repeat
   * (or a retry racing the first attempt, which loses on the unique index)
   * answers with the event first recorded under that key.
   */
  async create(
    tenantId: TenantId,
    dto: CreateEventDto & { idempotencyKey?: string },
  ): Promise<IEventLog> {
    if (dto.idempotencyKey) {
      const prior = await this.priorCreate(tenantId, dto.idempotencyKey);
      if (prior) return prior;
    }

    const eventId = randomUUID();
    const timestamp = Date.now();

    let doc: Awaited<ReturnType<typeof this.eventLogRepo.create>>;

    try {
      await this.documents.withTransaction(async (tx) => {
        doc = await this.eventLogRepo.create(
          tenantId,
          {
            eventId,
            eventType: dto.eventType,
            userId: dto.userId,
            metadata: dto.metadata ?? {},
            timestamp,
            ...(dto.idempotencyKey
              ? { idempotencyKey: dto.idempotencyKey }
              : {}),
          },
          tx,
        );
        await this.outboxService.write(
          {
            topic: ANALYTICS_TOPIC,
            aggregateId: eventId,
            id: eventId,
            type: ANALYTICS_EVENT_RECORDED,
            tenantId,
            data: {
              eventId,
              eventType: dto.eventType,
              userId: dto.userId,
              metadata: dto.metadata ?? {},
              timestamp,
              tenantId,
            },
          },
          tx,
        );
      });
    } catch (err) {
      if (dto.idempotencyKey && isDuplicateKey(err)) {
        const prior = await this.priorCreate(tenantId, dto.idempotencyKey);
        if (prior) return prior;
      }
      throw err;
    }

    return AnalyticsTransformer.toResponse(doc!);
  }

  /** The event an earlier request with this idempotency key recorded. */
  private async priorCreate(
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<IEventLog | undefined> {
    const prior = await this.eventLogRepo.findByIdempotencyKey(
      tenantId,
      idempotencyKey,
    );
    if (!prior) return undefined;
    this.logger.info(
      'create-repeated',
      'Repeated CreateEvent answered with the event it recorded',
      { tenantId, 'analytics.event_id': prior.eventId },
    );
    return AnalyticsTransformer.toResponse(prior);
  }

  // ── Stats (cached OLAP query) ──────────────────────────────────────
  /**
   * Per-type counts of the last 24 h, cached per tenant for
   * ANALYTICS_CACHE_TTL_SEC: up to that much staleness is the contract, so
   * writes do not invalidate it (under traffic every write would, and the
   * cache would never hit). Concurrent misses share one OLAP query
   * (getOrLoad). A failed query throws: nothing is cached, and the caller
   * gets UNAVAILABLE instead of zero counts.
   */
  async getStats(tenantId: TenantId): Promise<IAnalyticsStats> {
    let loaded = false;
    const stats = await this.cache.getOrLoad<IAnalyticsStats>(
      ANALYTICS_STATS_CACHE.forTenant(tenantId),
      ANALYTICS_CACHE_TTL_SEC,
      async () => {
        loaded = true;
        const byType = await this.analyticsRepo.getStatsByType(
          Date.now() - STATS_WINDOW_MS,
          tenantId,
        );
        return {
          totalEvents: byType.reduce((sum, r) => sum + r.count, 0),
          byType,
          cachedAt: Date.now(),
          fromCache: false,
        };
      },
    );
    return { ...stats, fromCache: !loaded };
  }

  // ── Recent events from MongoDB ─────────────────────────────────────
  async getRecent(tenantId: TenantId): Promise<IEventLog[]> {
    const docs = await this.eventLogRepo.findAll(tenantId, 20);
    return docs.map((doc) => AnalyticsTransformer.toResponse(doc));
  }

  /** A page of events, and where it ends when there are more. */
  async listEvents(
    tenantId: TenantId,
    filter: EventFilter,
    size: number,
    after?: EventPosition,
  ): Promise<{ events: IEventLog[]; next?: EventPosition }> {
    // One more than asked for tells whether there is another page.
    const rows = await this.analyticsRepo.listEvents(
      tenantId,
      filter,
      Date.now() - EVENTS_WINDOW_MS,
      size + 1,
      after,
    );
    const events = rows.slice(0, size);
    const last = events.at(-1);
    return {
      events,
      next:
        rows.length > size && last
          ? { ts: last.timestamp, eventId: last.eventId }
          : undefined,
    };
  }

  async getMinutelyStats(tenantId: TenantId, minutes = 60) {
    return this.analyticsRepo.getMinutelyStats(minutes, tenantId);
  }
}

/** A unique-index violation (MongoDB E11000). */
function isDuplicateKey(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === 11000;
}
