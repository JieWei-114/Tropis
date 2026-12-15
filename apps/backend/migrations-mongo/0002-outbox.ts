import type { MongoMigration } from '../scripts/lib/mongo-migrations';
import { ensureIndex } from '../scripts/lib/mongo-migrations';
import {
  OUTBOX_COLLECTION,
  OUTBOX_HEAD_DUE_INDEX,
  OUTBOX_HEADS_COLLECTION,
  OUTBOX_INDEXES,
} from '../src/infrastructure/outbox/outbox.indexes';
import { DEFAULT_OUTBOX_RETENTION_DAYS } from '../src/infrastructure/outbox/outbox.constants';
import { OutboxStatus } from '../src/infrastructure/outbox/outbox.schema';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The outbox indexes (src/infrastructure/outbox/outbox.indexes.ts), and an
 * expiry for terminal rows written before retention existed, which the
 * relay's sweep used to backfill every minute. The backfill uses the
 * default retention; a deployment with OUTBOX_RETENTION_DAYS set keeps it
 * for every row written since. The older `aggregateId_1_createdAt_1__id_1`
 * and `status_1` indexes are left in place; dropping them is a separate,
 * deliberate step once this release is the only one running.
 */
const migration: MongoMigration = {
  description:
    'outbox: open-rows-by-seq head index, status, retention TTL; expiry backfill',
  async up(db, log) {
    for (const spec of OUTBOX_INDEXES) {
      log(`${spec.name}: ${await ensureIndex(db, OUTBOX_COLLECTION, spec)}`);
    }
    log(
      `${OUTBOX_HEAD_DUE_INDEX.name}: ${await ensureIndex(
        db,
        OUTBOX_HEADS_COLLECTION,
        OUTBOX_HEAD_DUE_INDEX,
      )}`,
    );
    const res = await db.collection(OUTBOX_COLLECTION).updateMany(
      {
        status: { $in: [OutboxStatus.DISPATCHED, OutboxStatus.SKIPPED] },
        expireAt: null,
      },
      {
        $set: {
          expireAt: new Date(
            Date.now() + DEFAULT_OUTBOX_RETENTION_DAYS * DAY_MS,
          ),
        },
      },
    );
    log(`terminal rows given an expiry: ${res.modifiedCount}`);
  },
};

export default migration;
