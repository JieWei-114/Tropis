import {
  ensureIndex,
  type MongoMigration,
} from '../scripts/lib/mongo-migrations';
import {
  OUTBOX_LEASE_EXPIRY_INDEX,
  OUTBOX_LEASES_COLLECTION,
} from '../src/infrastructure/outbox/outbox.indexes';

/** The relay's leases, which used to be Redis keys (outbox.leases.ts). */
const migration: MongoMigration = {
  description: 'outbox: expiry of the relay leases',
  async up(db, log) {
    log(
      `${OUTBOX_LEASE_EXPIRY_INDEX.name}: ${await ensureIndex(
        db,
        OUTBOX_LEASES_COLLECTION,
        OUTBOX_LEASE_EXPIRY_INDEX,
      )}`,
    );
  },
};

export default migration;
