import type { IndexSpec } from '../../../infrastructure/documents/indexes';

export const NOTIFICATION_LEDGER_COLLECTION = 'notification_ledger';

/** How long a sent notification's dedup key is remembered. */
export const NOTIFICATION_LEDGER_RETENTION_DAYS = 90;

/**
 * wasSent / recordSent: one row per (tenant, dedup key), so two writers of
 * the same key end with one row.
 */
export const NOTIFICATION_LEDGER_KEY_INDEX: IndexSpec = {
  name: 'notification_ledger_tenant_key_unique',
  key: { tenantId: 1, key: 1 },
  unique: true,
};

/** Retention: MongoDB deletes a row at its `expireAt`. */
export const NOTIFICATION_LEDGER_RETENTION_INDEX: IndexSpec = {
  name: 'expireAt_1',
  key: { expireAt: 1 },
  expireAfterSeconds: 0,
};

export const NOTIFICATION_LEDGER_INDEXES: readonly IndexSpec[] = [
  NOTIFICATION_LEDGER_KEY_INDEX,
  NOTIFICATION_LEDGER_RETENTION_INDEX,
];
