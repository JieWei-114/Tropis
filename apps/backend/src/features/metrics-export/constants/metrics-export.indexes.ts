import type { IndexSpec } from '../../../infrastructure/documents/indexes';

export const METRICS_EXPORTS_COLLECTION = 'metrics_exports';

export const METRICS_EXPORTS_INDEXES: readonly IndexSpec[] = [
  // A request sent twice makes one export.
  {
    name: 'metrics_exports_request',
    key: { tenantId: 1, requestId: 1 },
    unique: true,
  },
  // Retention: MongoDB deletes a row at its `expireAt`.
  {
    name: 'metrics_exports_expire',
    key: { expireAt: 1 },
    expireAfterSeconds: 0,
  },
];
