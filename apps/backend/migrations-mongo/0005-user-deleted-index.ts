import type { MongoMigration } from '../scripts/lib/mongo-migrations';
import { ensureIndex } from '../scripts/lib/mongo-migrations';
import {
  USER_COLLECTION,
  USER_DELETED_INDEX,
} from '../src/foundation/user/constants/user.indexes';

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
