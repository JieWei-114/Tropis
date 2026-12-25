import type { mongo } from 'mongoose';
import { toTenantId } from '../../../kernel/keyspace';
import { USER_COLLECTION } from '../constants/user.indexes';
import type { SealedPersonalData } from '../schemas/user.schema';
import {
  USER_LOOKUP_KEY_COLLECTION,
  type UserLookupKey,
} from '../schemas/user-lookup-key.schema';
import type { PersonalDataCipher } from '../repositories/personal-data.cipher';

interface StoredUser {
  _id: mongo.ObjectId;
  tenantId: string;
  name?: string;
  email: string;
  age?: number;
  personal?: SealedPersonalData;
  updatedAt?: Date;
}

export interface ResealOutcome {
  /** Records that held readable personal data. */
  plain: number;
  /** Records whose key the previous master key had wrapped. */
  rewrapped: number;
  /** Tenants whose key for looking up emails the previous one had wrapped. */
  lookupKeys: number;
  /** Users left readable: another live user of the tenant has their email. */
  taken: string[];
}

/** Still readable, and not on purpose (an anonymized record is). */
const PLAIN = { personal: { $exists: false }, anonymizedAt: null };

export const countPlainUsers = (db: mongo.Db): Promise<number> =>
  db.collection(USER_COLLECTION).countDocuments(PLAIN);

/**
 * How many tenants' lookup keys the previous USER_DATA_KEY still wraps; with
 * `change` they are wrapped anew. A tenant whose key opens with neither master
 * key could sign nobody in, so it stops here.
 */
export async function resealLookupKeys(
  db: mongo.Db,
  personal: PersonalDataCipher,
  change: boolean,
): Promise<number> {
  const keys = db.collection<UserLookupKey>(USER_LOOKUP_KEY_COLLECTION);
  let count = 0;
  for await (const { _id, wrapped } of keys.find()) {
    const to = await personal.rewrappedLookupKey(toTenantId(_id), wrapped);
    if (!to) continue;
    count += change
      ? (await keys.updateOne({ _id, wrapped }, { $set: { wrapped: to } }))
          .modifiedCount
      : 1;
  }
  return count;
}

/**
 * Brings every user record to the current keys: encrypts one from before
 * personal data was, and wraps again each key the previous USER_DATA_KEY had
 * wrapped, the tenants' lookup keys included. Reads and changes do the same to
 * what they touch; this reaches the others, so that the previous key can be
 * thrown away. Safe to run again, and while the app runs: a record changed
 * meanwhile is left to whoever changed it or to the next run.
 */
export async function resealUsers(
  db: mongo.Db,
  personal: PersonalDataCipher,
): Promise<ResealOutcome> {
  const users = db.collection<StoredUser>(USER_COLLECTION);
  const outcome: ResealOutcome = {
    plain: 0,
    rewrapped: 0,
    lookupKeys: await resealLookupKeys(db, personal, true),
    taken: [],
  };

  for await (const user of users.find(PLAIN)) {
    const tenantId = toTenantId(user.tenantId);
    const sealed = await personal.seal(tenantId, String(user._id), user);
    const email = await personal.emailTag(tenantId, user.email);
    const change = users.updateOne(
      // As it was read, or a change made since would be lost.
      {
        _id: user._id,
        email: user.email,
        updatedAt: user.updatedAt ?? null,
        ...PLAIN,
      } as mongo.Filter<StoredUser>,
      {
        $set: { personal: sealed, email },
        $unset: { name: '', age: '' },
      },
    );
    try {
      outcome.plain += (await change).modifiedCount;
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err;
      outcome.taken.push(String(user._id));
    }
  }

  for await (const user of users.find({ personal: { $exists: true } })) {
    const from = user.personal!;
    await personal.open(
      toTenantId(user.tenantId),
      String(user._id),
      from,
      async (to) => {
        const { modifiedCount } = await users.updateOne(
          { _id: user._id, 'personal.key': from.key },
          { $set: { 'personal.key': to } },
        );
        outcome.rewrapped += modifiedCount;
      },
    );
  }
  return outcome;
}
