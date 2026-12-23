import type { IndexSpec } from '../../../infrastructure/documents/indexes';

/** The event log collection (Mongoose's name for the EventLog model). */
export const EVENT_LOG_COLLECTION = 'eventlogs';

/**
 * A tenant's events, newest first: findAll (GetRecent) and countAll by its
 * tenantId prefix. The only read path of the collection.
 */
export const EVENT_LOG_RECENT_INDEX: IndexSpec = {
  name: 'tenantId_1_timestamp_-1',
  key: { tenantId: 1, timestamp: -1 },
};

/**
 * One event per CreateEvent idempotency key in a tenant: findByIdempotencyKey
 * on a repeated request, and the race of a request and its retry arriving
 * together (the loser's E11000 resolves to the winner's event). Partial on
 * events created with a key, so keyless events cost no index entry.
 */
export const EVENT_LOG_IDEMPOTENCY_INDEX: IndexSpec = {
  name: 'eventlogs_tenant_idempotency_unique',
  key: { tenantId: 1, idempotencyKey: 1 },
  unique: true,
  partialFilterExpression: { idempotencyKey: { $type: 'string' } },
};

export const EVENT_LOG_INDEXES: readonly IndexSpec[] = [
  EVENT_LOG_RECENT_INDEX,
  EVENT_LOG_IDEMPOTENCY_INDEX,
];

/** Without it a retried CreateEvent records the event twice, so boot fails when it is missing. */
export const EVENT_LOG_REQUIRED_INDEXES: readonly IndexSpec[] = [
  EVENT_LOG_IDEMPOTENCY_INDEX,
];
