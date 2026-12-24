import { EVENT_TYPES, topicOf } from '@tropis/contracts-events';
import { defineKey } from '../../../kernel/keyspace';

/**
 * Logical topic, from the event's contract (proto/events/v1/analytics.proto);
 * the Flink job (services/flink) reads it too.
 */
export const ANALYTICS_TOPIC = topicOf(EVENT_TYPES.ANALYTICS_EVENT_RECORDED);
export const ANALYTICS_SUBSCRIPTION = 'analytics-processor-sub';

/** Reads user-events: deletes an erased user's rows. */
export const ANALYTICS_ERASURE_SUBSCRIPTION = 'analytics-user-erasure-sub';

/** CloudEvents type of every analytics event; the analytics type is in `data.eventType`. */
export const ANALYTICS_EVENT_RECORDED = EVENT_TYPES.ANALYTICS_EVENT_RECORDED;

/** Upper bound on the minutely-stats window a single call may request. */
export const MAX_MINUTES = 24 * 60;

/** ListEvents: page sizes, and how far back it reads. */
export const EVENTS_PAGE_SIZE = 100;
export const MAX_EVENTS_PAGE_SIZE = 500;
export const EVENTS_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** Authorization resource of this feature (policy/authz.rego). */
export const ANALYTICS_RESOURCE = 'analytics';

/** Cached 24 h stats per tenant: forTenant(tenantId). */
export const ANALYTICS_STATS_CACHE = defineKey({
  capability: 'cache',
  module: 'analytics',
  name: 'stats',
  version: 'v1',
});
export const ANALYTICS_CACHE_TTL_SEC = 30;

/**
 * Consumer dedup per domain event id: global(eventId). It saves the insert
 * work of a redelivery; correctness does not depend on it, because the OLAP
 * table deduplicates by event_id itself (ANALYTICS_EVENTS_TABLE).
 */
export const ANALYTICS_EVENT_SEEN = defineKey({
  capability: 'dedup',
  module: 'analytics',
  name: 'event-seen',
  version: 'v1',
});

/**
 * ReplacingMergeTree keyed on event_id (infra/clickhouse/init-analytics.sql):
 * read it with FINAL so a replayed row not merged yet counts once.
 */
export const ANALYTICS_EVENTS_TABLE = 'logs.analytics_events_v2';
/**
 * Per-minute aggregate: an AggregatingMergeTree whose `events` column is a
 * uniqExact state over event_id, read with uniqExactMerge(events).
 */
export const ANALYTICS_MINUTELY_TABLE = 'logs.analytics_minutely_v2_agg';

/**
 * Roles whose sockets receive the live analytics feed: the roles
 * policy/authz.rego grants `analytics:read`. Self-registered members hold
 * none of them, so the feed never reaches them.
 */
export const ANALYTICS_LIVE_FEED_ROLES = ['admin', 'editor', 'viewer'] as const;
