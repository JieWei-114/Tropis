import type { MongoMigration } from '../../../../infrastructure/migrations/mongo-step';
import { ensureIndex } from '../../../../infrastructure/migrations/mongo-step';
import {
  USER_COLLECTION,
  USER_INDEXES,
  USER_PROVIDER_INDEX,
} from '../../constants/user.indexes';

/**
 * The users indexes (src/foundation/user/constants/user.indexes.ts). Before
 * the provider index becomes unique, any live duplicate provider identity
 * (two accounts created by concurrent first OAuth sign-ins) is reported by
 * id and the step stops: which account to keep is a decision for a person.
 * The older single-field indexes and the non-unique provider index are
 * left in place; dropping them is a separate, deliberate step.
 */
const migration: MongoMigration = {
  description: 'users: unique live email and provider identity, tenant list',
  async up(db, log) {
    const duplicates = await db
      .collection(USER_COLLECTION)
      .aggregate<{ _id: unknown; ids: unknown[] }>([
        { $match: USER_PROVIDER_INDEX.partialFilterExpression ?? {} },
        {
          $group: {
            _id: {
              tenantId: '$tenantId',
              provider: '$provider',
              providerId: '$providerId',
            },
            ids: { $push: '$_id' },
            count: { $sum: 1 },
          },
        },
        { $match: { count: { $gt: 1 } } },
        { $limit: 50 },
      ])
      .toArray();
    if (duplicates.length) {
      throw new Error(
        `Live users share a provider identity; merge or soft-delete all but one, then re-run: ${JSON.stringify(duplicates)}`,
      );
    }
    for (const spec of [...USER_INDEXES, USER_PROVIDER_INDEX]) {
      log(`${spec.name}: ${await ensureIndex(db, USER_COLLECTION, spec)}`);
    }
  },
};

export default migration;
