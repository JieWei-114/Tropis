import type { MongoMigration } from '../../../../infrastructure/migrations/mongo-step';
import { ensureIndex } from '../../../../infrastructure/migrations/mongo-step';
import {
  METRICS_EXPORTS_COLLECTION,
  METRICS_EXPORTS_INDEXES,
} from '../../constants/metrics-export.indexes';

/** Exports of the product metrics (src/features/metrics-export). */
const migration: MongoMigration = {
  description: 'metrics exports: one per request, gone when they expire',
  async up(db, log) {
    for (const index of METRICS_EXPORTS_INDEXES) {
      log(
        `${index.name}: ${await ensureIndex(db, METRICS_EXPORTS_COLLECTION, index)}`,
      );
    }
  },
};

export default migration;
