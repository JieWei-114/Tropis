import type { MongoMigration } from '../../../../infrastructure/migrations/mongo-step';
import { ensureIndex } from '../../../../infrastructure/migrations/mongo-step';
import {
  USER_COLLECTION,
  USER_DELETED_INDEX,
} from '../../constants/user.indexes';

/**
 * The deleted-users index the daily anonymization reads
 * (src/foundation/user/constants/user.indexes.ts, USER_DELETED_INDEX).
 */
const migration: MongoMigration = {
  description: 'users: deleted users by tenant and deletion time',
  async up(db, log) {
    log(
      `${USER_DELETED_INDEX.name}: ${await ensureIndex(db, USER_COLLECTION, USER_DELETED_INDEX)}`,
    );
  },
};

export default migration;
