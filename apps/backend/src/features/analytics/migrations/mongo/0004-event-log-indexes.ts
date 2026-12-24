import type { MongoMigration } from '../../../../infrastructure/migrations/mongo-step';
import { ensureIndex } from '../../../../infrastructure/migrations/mongo-step';
import {
  EVENT_LOG_COLLECTION,
  EVENT_LOG_INDEXES,
} from '../../constants/analytics.indexes';

/**
 * The analytics event log's indexes
 * (src/features/analytics/constants/analytics.indexes.ts): the recent-events
 * index and the unique (tenant, idempotency key) that keeps CreateEvent
 * idempotent. The older single-field indexes on tenantId, eventType, userId
 * and timestamp no longer serve a query; they are left in place, and
 * dropping them is a separate, deliberate step once this release is the
 * only one running.
 */
const migration: MongoMigration = {
  description:
    'eventlogs: recent-events index, unique tenant + idempotency key',
  async up(db, log) {
    for (const spec of EVENT_LOG_INDEXES) {
      log(`${spec.name}: ${await ensureIndex(db, EVENT_LOG_COLLECTION, spec)}`);
    }
  },
};

export default migration;
