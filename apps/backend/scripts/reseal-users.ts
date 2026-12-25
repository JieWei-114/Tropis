/**
 * Encrypts the user records still readable from before personal data was
 * encrypted, and rewraps the keys the previous USER_DATA_KEY had wrapped: run
 * it after a rotation, before USER_DATA_KEY_PREVIOUS is emptied
 * (docs/deployment.md#rotation). Needs the keys the backend runs with.
 *
 *   MONGODB_URI='<uri>' USER_DATA_KEY=... pnpm --filter @tropis/backend users:reseal            # report only
 *   MONGODB_URI='<uri>' USER_DATA_KEY=... pnpm --filter @tropis/backend users:reseal --confirm  # change
 */
import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import mongoose from 'mongoose';
import {
  countPlainUsers,
  resealLookupKeys,
  resealUsers,
} from '../src/foundation/user/migrations/reseal-users';
import { UserLookupKeysRepository } from '../src/foundation/user/repositories/user-lookup-keys.repository';
import {
  UserLookupKey,
  UserLookupKeySchema,
} from '../src/foundation/user/schemas/user-lookup-key.schema';
import { PersonalDataCipher } from '../src/foundation/user/repositories/personal-data.cipher';
import { userDataKeys } from '../src/infrastructure/crypto/data-keys.module';
import { withDb } from './lib/db';

const config = {
  get: (key: string) => process.env[key],
  getOrThrow: (key: string) => {
    const value = process.env[key];
    if (!value) throw new Error(`${key} is not set`);
    return value;
  },
} as unknown as ConfigService;

async function main(): Promise<void> {
  const confirm = process.argv.includes('--confirm');
  await withDb(async () => {
    const db = mongoose.connection.db!;
    const personal = new PersonalDataCipher(
      userDataKeys(config),
      new UserLookupKeysRepository(
        mongoose.model(UserLookupKey.name, UserLookupKeySchema) as never,
      ),
    );
    if (!confirm) {
      const lookupKeys = await resealLookupKeys(db, personal, false);
      console.log(
        `${await countPlainUsers(db)} users are still readable, and the previous USER_DATA_KEY still wraps the lookup key of ${lookupKeys} tenants. Run again with --confirm to encrypt them and to rewrap every key it had wrapped.`,
      );
      return;
    }
    const { plain, rewrapped, lookupKeys, taken } = await resealUsers(
      db,
      personal,
    );
    console.log(
      `${plain} users encrypted, ${rewrapped} user keys and ${lookupKeys} tenant lookup keys rewrapped.`,
    );
    if (taken.length) {
      throw new Error(
        `these users share their email with another account and stay readable; change one address of each pair and run again: ${taken.join(', ')}`,
      );
    }
  });
}

main().catch((err: Error) => {
  console.error(`reseal-users failed: ${err.message}`);
  process.exit(1);
});
