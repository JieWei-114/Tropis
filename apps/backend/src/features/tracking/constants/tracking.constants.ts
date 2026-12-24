import { EVENT_TYPES, topicOf } from '@tropis/contracts-events';
import { defineKey } from '../../../kernel/keyspace';

/**
 * Logical topic carrying raw user-behavior tracking batches, from the
 * event's contract (proto/events/v1/tracking.proto).
 */
export const TRACKING_TOPIC = topicOf(EVENT_TYPES.TRACKING_BATCH_RECEIVED);

/** Envelope type of one published tracking batch. */
export const TRACKING_BATCH_EVENT_TYPE = EVENT_TYPES.TRACKING_BATCH_RECEIVED;

/** Authorization resource the insights read is checked against. */
export const TRACKING_INSIGHTS_RESOURCE = 'analytics';

/** Subscription used by the in-process ClickHouse sink. */
export const TRACKING_SUBSCRIPTION = 'tracking-processor-sub';

/** Reads user-events: deletes an erased user's rows. */
export const TRACKING_ERASURE_SUBSCRIPTION = 'tracking-user-erasure-sub';

/** Maximum events accepted per ingest batch (POST /api/v1/track). */
export const TRACKING_MAX_BATCH = 100;

/** Maximum length of free-text string fields on an ingested event. */
export const TRACKING_MAX_FIELD_LEN = 1024;

/**
 * OLAP destination table: a ReplacingMergeTree keyed on event_id
 * (migrations/clickhouse), so every read uses FINAL and a
 * duplicate not merged yet counts once.
 */
export const TRACKING_TABLE = 'logs.user_behavior_v2';

/** Insights defaults. */
export const TRACKING_INSIGHTS_DEFAULT_DAYS = 7;
export const TRACKING_TOP_PAGES_LIMIT = 10;
export const TRACKING_RECENT_LIMIT = 20;

/**
 * Consumer write marker per event: forTenant(tenantId, eventId). Every event
 * carries a client-generated eventId and a retried batch is the normal case
 * (navigator.sendBeacon and the SDK retry on network failure); the marker
 * stops a retried or redelivered event from being inserted again. Counts do
 * not depend on it: TRACKING_TABLE deduplicates by event id.
 */
export const TRACKING_EVENT_WRITTEN = defineKey({
  capability: 'dedup',
  module: 'tracking',
  name: 'event-written',
  version: 'v1',
});

/**
 * Marker TTL. Long enough to cover client retry windows and a broker outage,
 * short enough that the key space stays bounded at ingest volume.
 */
export const TRACKING_SEEN_TTL_SECONDS = 24 * 60 * 60;

/** Counter of events the consumer skipped because they were already written. */
export const TRACKING_DUPLICATES_METRIC =
  'tropis_tracking_duplicate_events_dropped_total';

/** Cached insights per tenant and window: forTenant(tenantId, days). */
export const TRACKING_INSIGHTS_CACHE = defineKey({
  capability: 'cache',
  module: 'tracking',
  name: 'insights',
  version: 'v1',
});
export const TRACKING_INSIGHTS_CACHE_TTL_SEC = 60;

/**
 * The recent-events read looks at this many days first, and widens to the
 * insights window only when they hold no event, so a dashboard load does
 * not scan the tenant's whole history.
 */
export const TRACKING_RECENT_FIRST_DAYS = 1;

/** How far a client's clock may run ahead before its event times are not used. */
export const TRACKING_CLOCK_AHEAD_MAX_MS = 24 * 60 * 60 * 1000;
