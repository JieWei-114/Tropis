/**
 * Moving what accounts sign in with from `users` to `credentials`, in two
 * steps so there is always a way back (expand, then contract):
 *
 * - copyUserCredentials (migration 0006): copies, removes nothing. The
 *   release before it still finds its own fields.
 * - dropUserCredentialFields (scripts/drop-user-credential-fields.ts):
 *   removes the old fields and their index. Destructive, so an operator runs
 *   it, once no process of the release before 0006 is left.
 */
import type { mongo } from 'mongoose';
import { CREDENTIALS_COLLECTION } from '../../src/foundation/identity/constants/credentials.indexes';
import {
  USER_COLLECTION,
  USER_PROVIDER_INDEX,
} from '../../src/foundation/user/constants/user.indexes';

/** Users that hold something to sign in with (an OAuth account held a hash of ''). */
const HOLDS_CREDENTIALS = {
  $or: [{ passwordHash: { $gt: '' } }, { provider: { $type: 'string' } }],
};

const HOLDS_OLD_FIELDS = {
  $or: [
    { passwordHash: { $exists: true } },
    { provider: { $exists: true } },
    { providerId: { $exists: true } },
  ],
};

/** Copies in the server; an account that already has credentials keeps them. */
export async function copyUserCredentials(db: mongo.Db): Promise<number> {
  const target = db.collection(CREDENTIALS_COLLECTION);
  const before = await target.countDocuments();
  await db
    .collection(USER_COLLECTION)
    .aggregate([
      { $match: HOLDS_CREDENTIALS },
      {
        $project: {
          tenantId: 1,
          passwordHash: {
            $cond: [
              { $gt: ['$passwordHash', ''] },
              '$passwordHash',
              '$$REMOVE',
            ],
          },
          provider: 1,
          providerId: 1,
          deletedAt: { $ifNull: ['$deletedAt', null] },
          createdAt: 1,
          updatedAt: 1,
        },
      },
      {
        $merge: {
          into: CREDENTIALS_COLLECTION,
          on: '_id',
          whenMatched: 'keepExisting',
          whenNotMatched: 'insert',
        },
      },
    ])
    .toArray();
  return (await target.countDocuments()) - before;
}

export interface DropFieldsOutcome {
  kind: 'dry-run' | 'dropped';
  /** Users that hold the old fields. */
  users: number;
  /** Accounts the old release created after 0006; copied before the drop. */
  uncopied: number;
}

export async function dropUserCredentialFields(
  db: mongo.Db,
  options: { confirm: boolean },
): Promise<DropFieldsOutcome> {
  const collection = db.collection(USER_COLLECTION);
  const users = await collection.countDocuments(HOLDS_OLD_FIELDS);
  if (!options.confirm) {
    const [row] = await collection
      .aggregate<{ n: number }>([
        { $match: HOLDS_CREDENTIALS },
        {
          $lookup: {
            from: CREDENTIALS_COLLECTION,
            localField: '_id',
            foreignField: '_id',
            as: 'copied',
          },
        },
        { $match: { copied: { $size: 0 } } },
        { $count: 'n' },
      ])
      .toArray();
    return { kind: 'dry-run', users, uncopied: row?.n ?? 0 };
  }
  const uncopied = await copyUserCredentials(db);
  await collection.updateMany(HOLDS_OLD_FIELDS, {
    $unset: { passwordHash: '', provider: '', providerId: '' },
  });
  const indexes = await collection.listIndexes().toArray();
  if (indexes.some((index) => index.name === USER_PROVIDER_INDEX.name)) {
    await collection.dropIndex(USER_PROVIDER_INDEX.name);
  }
  return { kind: 'dropped', users, uncopied };
}
