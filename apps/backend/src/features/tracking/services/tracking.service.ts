import { Injectable, Inject } from '@nestjs/common';
import { encodeEventData } from '@tropis/contracts-events';
import type { TenantId } from '../../../kernel/keyspace';
import { AppError, isAppError } from '../../../kernel/errors';
import {
  TENANT_DIRECTORY,
  assertTenantActive,
  type TenantDirectory,
  type TenantRecord,
} from '../../../kernel/tenant/tenant-directory.port';
import { createLogger } from '../../../kernel/observability/logger';
import {
  CACHE,
  type CachePort,
} from '../../../infrastructure/cache/cache.port';
import {
  FLAGS,
  assertFeatureOn,
  type FlagsPort,
} from '../../../infrastructure/flags/flags.port';
import { MESSAGING } from '../../../infrastructure/messaging/messaging.port';
import type { MessagingPort } from '../../../infrastructure/messaging/messaging.port';
import { TrackingRepository } from '../repositories/tracking.repository';
import { TrackBatchDto } from '../dto/track-event.dto';
import {
  TRACKING_CLOCK_AHEAD_MAX_MS,
  TRACKING_TOPIC,
  TRACKING_INSIGHTS_DEFAULT_DAYS,
  TRACKING_BATCH_EVENT_TYPE,
  TRACKING_INSIGHTS_CACHE,
  TRACKING_INSIGHTS_CACHE_TTL_SEC,
} from '../constants/tracking.constants';
import {
  ITrackingEvent,
  ITrackingInsights,
} from '../interfaces/tracking.interface';

/**
 * Ingest + read side of user-behavior tracking.
 *
 * DELIBERATE DEVIATION from the outbox rule in docs/tech-decisions.md:
 * tracking batches are published to the broker DIRECTLY, without the MongoDB
 * outbox. Behavioral events are high-volume; forcing every beacon through a
 * Mongo transaction would double the write load of the hottest endpoint in
 * the app. A failed publish answers SERVICE_UNAVAILABLE, so a tracker that
 * reads the answer keeps the batch and retries. Domain events
 * (identity.user.created, …) still MUST go through the outbox.
 *
 * Duplicates are not filtered at ingest: every event carries a
 * client-generated eventId, the consumer writes each one once per tenant
 * (TRACKING_EVENT_WRITTEN) and the OLAP table deduplicates by it, so a
 * retried batch costs one publish and is counted once.
 */
@Injectable()
export class TrackingService {
  private readonly logger = createLogger('tracking');

  constructor(
    private readonly trackingRepo: TrackingRepository,
    @Inject(MESSAGING) private readonly broker: MessagingPort,
    @Inject(TENANT_DIRECTORY) private readonly tenants: TenantDirectory,
    @Inject(CACHE) private readonly cache: CachePort,
    @Inject(FLAGS) private readonly flags: FlagsPort,
  ) {}

  /**
   * Ingest is accepted only for a registered, active tenant (directory
   * lookups are cached). A directory that cannot be read is
   * SERVICE_UNAVAILABLE, so a retrying tracker keeps its batch.
   */
  async assertAccepting(tenantId: TenantId): Promise<void> {
    await assertFeatureOn(this.flags, 'tracking-ingest', tenantId);
    let record: TenantRecord | null;
    try {
      record = await this.tenants.find(tenantId);
    } catch (err) {
      if (isAppError(err)) throw err;
      throw new AppError('SERVICE_UNAVAILABLE', { cause: err });
    }
    assertTenantActive(record);
  }

  /**
   * Enriches the batch with the server receipt time and tenant and
   * publishes it; resolves once the broker has it. The request waits for
   * it, so no ingest work outlives its request (shutdown drains requests)
   * and a 202 means the batch is on the broker. A failed publish throws
   * SERVICE_UNAVAILABLE.
   */
  async ingest(tenantId: TenantId, dto: TrackBatchDto): Promise<void> {
    const receivedAt = Date.now();
    const events: ITrackingEvent[] = dto.events.map((e) => ({
      eventId: e.eventId,
      eventName: e.eventName,
      anonymousId: e.anonymousId,
      userId: e.userId,
      sessionId: e.sessionId,
      tenantId,
      page: e.page,
      referrer: e.referrer ?? '',
      userAgent: e.userAgent ?? '',
      screen: e.screen ?? '',
      props: e.props ?? {},
      // A clock far ahead would keep the event on top of every recent list
      // until its date comes.
      timestamp:
        e.timestamp > receivedAt + TRACKING_CLOCK_AHEAD_MAX_MS
          ? receivedAt
          : e.timestamp,
      receivedAt,
    }));

    // Checked against the event's contract before the broker sees it: data
    // that does not match is this code's bug, not an outage to retry.
    const batch = encodeEventData(TRACKING_BATCH_EVENT_TYPE, {
      events,
    }) as object;
    try {
      await this.broker.publish(tenantId, TRACKING_TOPIC, batch, {
        event: { type: TRACKING_BATCH_EVENT_TYPE },
      });
    } catch (err) {
      this.logger.warn(
        'publish-failed',
        'Tracking publish failed; answering SERVICE_UNAVAILABLE so the tracker retries',
        { tenantId, 'tracking.events': events.length },
        err,
      );
      throw new AppError('SERVICE_UNAVAILABLE', {
        detail: 'Tracking batch could not be queued; retry it',
        cause: err,
      });
    }
  }

  /**
   * Dashboard aggregates from OLAP, cached per tenant and window for
   * TRACKING_INSIGHTS_CACHE_TTL_SEC: five scans of the window (one a funnel
   * over every visitor), so dashboard refreshes share one run (concurrent
   * misses single-flight). A failed query throws and nothing is cached.
   */
  async getInsights(
    tenantId: TenantId,
    days = TRACKING_INSIGHTS_DEFAULT_DAYS,
  ): Promise<ITrackingInsights> {
    const window = days > 0 ? days : TRACKING_INSIGHTS_DEFAULT_DAYS;
    return this.cache.getOrLoad(
      TRACKING_INSIGHTS_CACHE.forTenant(tenantId, String(window)),
      TRACKING_INSIGHTS_CACHE_TTL_SEC,
      async () => {
        const [topPages, eventsByName, dailyUniques, recent, funnel] =
          await Promise.all([
            this.trackingRepo.getTopPages(window, tenantId),
            this.trackingRepo.getEventsByName(window, tenantId),
            this.trackingRepo.getDailyUniques(window, tenantId),
            this.trackingRepo.getRecent(window, tenantId),
            this.trackingRepo.getFunnel(window, tenantId),
          ]);
        return { topPages, eventsByName, dailyUniques, recent, funnel };
      },
    );
  }
}
