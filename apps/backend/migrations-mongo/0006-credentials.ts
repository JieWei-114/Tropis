import type { MongoMigration } from '../scripts/lib/mongo-migrations';
import { ensureIndex } from '../scripts/lib/mongo-migrations';
import { copyUserCredentials } from '../scripts/lib/user-credentials';
import {
  CREDENTIALS_COLLECTION,
  CREDENTIALS_PROVIDER_INDEX,
} from '../src/foundation/identity/constants/credentials.indexes';

/**
 * Credentials get their own collection (src/foundation/identity). The index
 * comes first, so a duplicate provider identity stops the copy.
 */
const migration: MongoMigration = {
  description: 'credentials: password hashes and provider identities of users',
  async up(db, log) {
    log(
      `${CREDENTIALS_PROVIDER_INDEX.name}: ${await ensureIndex(db, CREDENTIALS_COLLECTION, CREDENTIALS_PROVIDER_INDEX)}`,
    );
    log(`copied ${await copyUserCredentials(db)} accounts`);
  },
};

export default migration;
