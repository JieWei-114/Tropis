import type { AnalyticsEventType } from '@tropis/shared';

export interface IEventLog {
  eventId: string;
  eventType: AnalyticsEventType;
  userId: string;
  metadata: Record<string, unknown>;
  timestamp: number;
}

export interface IEventTypeStat {
  eventType: string;
  count: number;
  lastSeen: number;
}

export interface IMinutelyStat {
  windowMs: number;
  eventType: string;
  count: number;
}

/** Where a page of events ends; the next one starts after it. */
export interface EventPosition {
  ts: number;
  eventId: string;
}

export interface EventFilter {
  eventType?: string;
  userId?: string;
}

export interface IAnalyticsStats {
  totalEvents: number;
  byType: IEventTypeStat[];
  cachedAt: number;
  fromCache: boolean;
}
