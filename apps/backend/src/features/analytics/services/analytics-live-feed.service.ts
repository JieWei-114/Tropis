import type { JsonObject } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import {
  REALTIME,
  type RealtimePort,
} from '../../../infrastructure/realtime/realtime.port';
import type { TenantId } from '../../../kernel/keyspace';
import { createLogger } from '../../../kernel/observability/logger';
import { ANALYTICS_LIVE_FEED_ROLES } from '../constants/analytics.constants';
import type { IEventLog } from '../interfaces/analytics.interface';

/** Events a digest carries whole; more than anyone reads in a second. */
export const LIVE_SAMPLE_SIZE = 20;

interface Digest {
  counts: Record<string, number>;
  sample: IEventLog[];
}

/**
 * What those who may read analytics see arrive: one digest per tenant and
 * second instead of a push per event, so a busy tenant costs its open
 * consoles, and Redis, no more than a quiet one. Sent as each second of the
 * clock ends, so the digests of several workers count the same seconds. Only
 * the last second is in memory, and only for show: the events are stored.
 */
@Injectable()
export class AnalyticsLiveFeed implements OnModuleDestroy {
  private readonly logger = createLogger('analytics');
  private readonly digests = new Map<TenantId, Digest>();
  private second = 0;
  private timer?: NodeJS.Timeout;

  constructor(@Inject(REALTIME) private readonly realtime: RealtimePort) {}

  add(tenantId: TenantId, event: IEventLog): void {
    if (!this.timer) {
      const now = Date.now();
      this.second = Math.floor(now / 1000);
      this.timer = setTimeout(() => void this.flush(), 1000 - (now % 1000));
      this.timer.unref();
    }
    let digest = this.digests.get(tenantId);
    if (!digest) {
      digest = { counts: {}, sample: [] };
      this.digests.set(tenantId, digest);
    }
    const { counts, sample } = digest;
    counts[event.eventType] = (counts[event.eventType] ?? 0) + 1;
    sample.push(event);
    if (sample.length > LIVE_SAMPLE_SIZE) sample.shift();
  }

  async onModuleDestroy(): Promise<void> {
    await this.flush();
  }

  private async flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    const digests = [...this.digests];
    this.digests.clear();
    const startTime = timestampFromMs(this.second * 1000);
    await Promise.all(
      digests.map(([tenantId, { counts, sample }]) =>
        this.realtime
          .publishToRoles(tenantId, ANALYTICS_LIVE_FEED_ROLES, {
            case: 'analyticsDigest',
            value: {
              startTime,
              counts,
              sample: sample.map((event) => ({
                eventId: event.eventId,
                eventType: event.eventType,
                userId: event.userId,
                metadata: event.metadata as JsonObject,
                eventTime: timestampFromMs(event.timestamp),
              })),
            },
          })
          .catch((err: unknown) =>
            this.logger.warn(
              'live-push-failed',
              'Live-feed push failed; its events are stored',
              { tenantId, 'analytics.live_sample': sample.length },
              err,
            ),
          ),
      ),
    );
  }
}
