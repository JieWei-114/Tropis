import { timestampMs } from '@bufbuild/protobuf/wkt';
import type { AnalyticsEvent as Pushed } from '../gen/realtime/v1/realtime_pb';
import type { AnalyticsEvent } from '../types';

/** A pushed analytics event as the api returns one (`fetchRecent`). */
export function toAnalyticsEvent(pushed: Pushed): AnalyticsEvent {
  const { eventId, eventType, userId, metadata, eventTime } = pushed;
  return {
    eventId,
    eventType,
    userId,
    metadata: metadata ?? {},
    timestamp: eventTime ? timestampMs(eventTime) : 0,
  };
}
