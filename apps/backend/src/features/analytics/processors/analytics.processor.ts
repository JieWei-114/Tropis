import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createLogger } from '../../../kernel/observability/logger';
import type { ConsumedEvent } from '../../../infrastructure/messaging/event-decoder';
import {
  EventHandler,
  type ConditionalConsumer,
} from '../../../infrastructure/messaging/event-handler.decorator';
import { Idempotency } from '../../../infrastructure/messaging/idempotency';
import {
  ANALYTICS_EVENT_SEEN,
  ANALYTICS_SUBSCRIPTION,
  ANALYTICS_TOPIC,
} from '../constants/analytics.constants';
import type { IEventLog } from '../interfaces/analytics.interface';
import { AnalyticsLiveFeed } from '../services/analytics-live-feed.service';
import { AnalyticsSinkService } from '../services/analytics-sink.service';

/** STREAM_ENGINE value under which this processor owns OLAP writes. */
const NODE_ENGINE = 'node';

/**
 * Writes each analytics event into OLAP when STREAM_ENGINE=node. One engine
 * owns that table in steady state: under STREAM_ENGINE=flink this processor
 * does not subscribe and the Flink job (services/flink) writes instead. The
 * table deduplicates by event_id, so the overlap of a node<->flink cutover
 * counts each event once; two writers kept running only double the work.
 * The dedup marker on the domain eventId skips a redelivery's insert.
 */
@Injectable()
export class AnalyticsProcessor implements ConditionalConsumer {
  private readonly logger = createLogger('analytics');

  constructor(
    private readonly idempotency: Idempotency,
    private readonly sink: AnalyticsSinkService,
    private readonly live: AnalyticsLiveFeed,
    private readonly config: ConfigService,
  ) {}

  shouldConsume(): boolean {
    const engine = this.config.get<string>('STREAM_ENGINE');
    if (engine === NODE_ENGINE) return true;
    this.logger.info(
      'olap-writer-external',
      'Analytics events are written to OLAP by another stream engine; not subscribing',
      { 'stream.engine': engine },
    );
    return false;
  }

  @EventHandler({
    topic: ANALYTICS_TOPIC,
    subscription: ANALYTICS_SUBSCRIPTION,
    module: 'analytics',
  })
  async handle({
    data,
    envelope,
    tenantId,
  }: ConsumedEvent<IEventLog>): Promise<void> {
    if (!data.eventId) {
      this.logger.warn(
        'event-id-missing',
        'Message carries no eventId; dropped',
        { 'cloudevents.event_id': envelope.id },
      );
      return;
    }
    const fresh = await this.idempotency.once(
      ANALYTICS_EVENT_SEEN.global(data.eventId),
      () => this.sink.store(tenantId, data),
    );
    if (fresh) this.live.add(tenantId, data);
  }
}
