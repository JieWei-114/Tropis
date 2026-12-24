import { Injectable } from '@nestjs/common';
import { InjectMetric } from '@willsoto/nestjs-prometheus';
import type { Counter } from 'prom-client';
import { createLogger } from '../../../kernel/observability/logger';
import type { ConsumedEvent } from '../../../infrastructure/messaging/event-decoder';
import { EventHandler } from '../../../infrastructure/messaging/event-handler.decorator';
import { Idempotency } from '../../../infrastructure/messaging/idempotency';
import {
  TRACKING_DUPLICATES_METRIC,
  TRACKING_EVENT_WRITTEN,
  TRACKING_SEEN_TTL_SECONDS,
  TRACKING_SUBSCRIPTION,
  TRACKING_TOPIC,
} from '../constants/tracking.constants';
import type { ITrackingEvent } from '../interfaces/tracking.interface';
import { TrackingSinkService } from '../services/tracking-sink.service';

/**
 * Broker → OLAP sink for user-behavior batches:
 *   POST /api/v1/track → TrackingService.ingest() → "tracking-events"
 *     → here → logs.user_behavior_v2
 *
 * Each message carries a whole client batch, so every receive is a natural
 * batch insert, for the envelope's tenant. Events naming another tenant or
 * no eventId are dropped; each remaining event is written once
 * (TRACKING_EVENT_WRITTEN), so a redelivered batch is not inserted twice.
 */
@Injectable()
export class TrackingProcessor {
  private readonly logger = createLogger('tracking');

  constructor(
    private readonly idempotency: Idempotency,
    private readonly sink: TrackingSinkService,
    @InjectMetric(TRACKING_DUPLICATES_METRIC)
    private readonly duplicatesSkipped: Counter<string>,
  ) {}

  @EventHandler({
    topic: TRACKING_TOPIC,
    subscription: TRACKING_SUBSCRIPTION,
    module: 'tracking',
  })
  async handle({
    data,
    tenantId: tenant,
  }: ConsumedEvent<{ events?: ITrackingEvent[] }>): Promise<void> {
    const batch = data.events ?? [];
    const own = batch.filter((e) => !e.tenantId || e.tenantId === tenant);
    if (own.length < batch.length) {
      this.logger.warn(
        'events-tenant-mismatch',
        'Tracking events naming another tenant dropped',
        { 'tracking.events_dropped': batch.length - own.length },
      );
    }
    const withId = own.filter((e) => e.eventId);
    if (withId.length < own.length) {
      this.logger.warn(
        'event-id-missing',
        'Tracking events without eventId dropped',
        { 'tracking.events_dropped': own.length - withId.length },
      );
    }
    const written = await this.idempotency.onceEach(
      withId,
      (e) => TRACKING_EVENT_WRITTEN.forTenant(tenant, e.eventId),
      (fresh) => this.sink.store(tenant, fresh),
      { seenTtlSeconds: TRACKING_SEEN_TTL_SECONDS },
    );
    if (written.length < withId.length) {
      // Counted as well as logged: the debug log is invisible in production,
      // and a sudden spike means a client is retrying beacons.
      this.duplicatesSkipped.inc(withId.length - written.length);
      this.logger.debug(
        'duplicates-skipped',
        'Already written tracking events skipped',
        { 'tracking.events_dropped': withId.length - written.length },
      );
    }
    if (written.length) await this.sink.notify(tenant, written.length);
  }
}
