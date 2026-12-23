import type { MongoMigration } from '../scripts/lib/mongo-migrations';
import { ensureIndex } from '../scripts/lib/mongo-migrations';
import {
  NOTIFICATION_LEDGER_COLLECTION,
  NOTIFICATION_LEDGER_INDEXES,
} from '../src/foundation/notification/constants/notification.indexes';

/**
 * The notification ledger's indexes
 * (src/foundation/notification/constants/notification.indexes.ts): the unique
 * (tenant, dedup key) the send-once rule relies on, and its retention TTL.
 */
const migration: MongoMigration = {
  description: 'notification_ledger: unique tenant + dedup key, retention TTL',
  async up(db, log) {
    for (const spec of NOTIFICATION_LEDGER_INDEXES) {
      log(
        `${spec.name}: ${await ensureIndex(db, NOTIFICATION_LEDGER_COLLECTION, spec)}`,
      );
    }
  },
};

export default migration;
