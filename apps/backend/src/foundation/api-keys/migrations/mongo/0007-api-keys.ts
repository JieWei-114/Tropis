import type { MongoMigration } from '../../../../infrastructure/migrations/mongo-step';
import { ensureIndex } from '../../../../infrastructure/migrations/mongo-step';
import {
  API_KEY_COLLECTION,
  API_KEY_TENANT_INDEX,
} from '../../constants/api-key.indexes';

/** The partner API key registry (src/foundation/api-keys). */
const migration: MongoMigration = {
  description: 'api_keys: keys of a tenant, newest first',
  async up(db, log) {
    log(
      `${API_KEY_TENANT_INDEX.name}: ${await ensureIndex(db, API_KEY_COLLECTION, API_KEY_TENANT_INDEX)}`,
    );
  },
};

export default migration;
