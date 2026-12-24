import type { MongoMigration } from '../../../../infrastructure/migrations/mongo-step';
import { ensureIndex } from '../../../../infrastructure/migrations/mongo-step';
import {
  POINTS_EVENTS_COLLECTION,
  POINTS_EVENTS_REQUEST_INDEX,
  POINTS_EVENTS_SEQ_INDEX,
  POINTS_KEYS_COLLECTION,
  POINTS_KEYS_USER_INDEX,
  POINTS_SNAPSHOTS_COLLECTION,
  POINTS_SNAPSHOTS_SEQ_INDEX,
} from '../../constants/points.indexes';

/** The points ledger (src/features/points). */
const migration: MongoMigration = {
  description: 'points ledger: entries, snapshots and keys, per person',
  async up(db, log) {
    for (const [collection, index] of [
      [POINTS_EVENTS_COLLECTION, POINTS_EVENTS_SEQ_INDEX],
      [POINTS_EVENTS_COLLECTION, POINTS_EVENTS_REQUEST_INDEX],
      [POINTS_SNAPSHOTS_COLLECTION, POINTS_SNAPSHOTS_SEQ_INDEX],
      [POINTS_KEYS_COLLECTION, POINTS_KEYS_USER_INDEX],
    ] as const) {
      log(`${index.name}: ${await ensureIndex(db, collection, index)}`);
    }
  },
};

export default migration;
