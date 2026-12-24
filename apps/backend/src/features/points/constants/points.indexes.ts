import type { IndexSpec } from '../../../infrastructure/documents/indexes';

export const POINTS_EVENTS_COLLECTION = 'points_events';
export const POINTS_SNAPSHOTS_COLLECTION = 'points_snapshots';
export const POINTS_KEYS_COLLECTION = 'points_keys';

/**
 * Reads one person's entries in order, and decides who is next: two writers
 * that saw the same balance both ask for the same number, and one is refused.
 */
export const POINTS_EVENTS_SEQ_INDEX: IndexSpec = {
  name: 'points_events_user_seq',
  key: { tenantId: 1, userId: 1, seq: 1 },
  unique: true,
};

/** A request sent twice makes one entry. */
export const POINTS_EVENTS_REQUEST_INDEX: IndexSpec = {
  name: 'points_events_request',
  key: { tenantId: 1, userId: 1, requestId: 1 },
  unique: true,
};

/** The snapshot nearest to an entry. */
export const POINTS_SNAPSHOTS_SEQ_INDEX: IndexSpec = {
  name: 'points_snapshots_user_seq',
  key: { tenantId: 1, userId: 1, stateVersion: 1, seq: 1 },
  unique: true,
};

export const POINTS_KEYS_USER_INDEX: IndexSpec = {
  name: 'points_keys_user',
  key: { tenantId: 1, userId: 1 },
  unique: true,
};
