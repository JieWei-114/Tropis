import { timestampMs } from '@bufbuild/protobuf/wkt';
import type { AnalyticsDigest as Pushed } from '../gen/realtime/v1/realtime_pb';
import type { AnalyticsEvent } from '../types';

/**
 * The analytics events of one second. Several digests may count the same
 * second, one from each server process: add them up.
 */
export interface AnalyticsDigest {
  /** The whole second it counts, in epoch milliseconds by the server's clock. */
  startMs: number;
  /** Events by type. */
  counts: Record<string, number>;
  /** The newest of them, oldest first, as the api returns one (`fetchRecent`). */
  sample: AnalyticsEvent[];
}

export function toAnalyticsDigest(pushed: Pushed): AnalyticsDigest {
  return {
    startMs: pushed.startTime ? timestampMs(pushed.startTime) : 0,
    counts: pushed.counts,
    sample: pushed.sample.map((event) => ({
      eventId: event.eventId,
      eventType: event.eventType,
      userId: event.userId,
      metadata: event.metadata ?? {},
      timestamp: event.eventTime ? timestampMs(event.eventTime) : 0,
    })),
  };
}
