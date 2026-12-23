import type { IndexSpec } from '../documents/indexes';

/** The outbox rows' collection (outbox.schema.ts). */
export const OUTBOX_COLLECTION = 'outbox';

/**
 * headOf, on every row the relay publishes: an aggregate's open rows in
 * write order. Status is in the key, so the walk skips the aggregate's
 * DISPATCHED history (kept OUTBOX_RETENTION_DAYS) instead of reading through
 * it; `status $in` over three values merges three ordered ranges.
 */
export const OUTBOX_HEAD_INDEX: IndexSpec = {
  name: 'outbox_aggregate_open_by_seq',
  key: { aggregateId: 1, status: 1, seq: 1, createdAt: 1, _id: 1 },
};

/**
 * repairHeads (aggregates with open rows) and the operator commands that
 * filter by status (outbox-dead, outbox-status).
 */
export const OUTBOX_STATUS_INDEX: IndexSpec = {
  name: 'status_1_aggregateId_1',
  key: { status: 1, aggregateId: 1 },
};

/** Retention: MongoDB deletes a terminal row at its `expireAt`. */
export const OUTBOX_RETENTION_INDEX: IndexSpec = {
  name: 'expireAt_1',
  key: { expireAt: 1 },
  expireAfterSeconds: 0,
};

export const OUTBOX_INDEXES: readonly IndexSpec[] = [
  OUTBOX_HEAD_INDEX,
  OUTBOX_STATUS_INDEX,
  OUTBOX_RETENTION_INDEX,
];

/** The heads' collection. */
export const OUTBOX_HEADS_COLLECTION = 'outbox_heads';

/** dueAggregates: heads whose next row is due, longest-waiting first. */
export const OUTBOX_HEAD_DUE_INDEX: IndexSpec = {
  name: 'dueAt_1',
  key: { dueAt: 1 },
};

/** The relay leases' collection. */
export const OUTBOX_LEASES_COLLECTION = 'outbox_leases';

/** Deletes a crashed relay's lease on an aggregate that has no more events. */
export const OUTBOX_LEASE_EXPIRY_INDEX: IndexSpec = {
  name: 'until_1',
  key: { until: 1 },
  expireAfterSeconds: 0,
};
