import { LocalDataKeys } from '../../src/infrastructure/crypto/adapters/local/local-data-keys.adapter';
import { USER_DATA_KEYS } from '../../src/infrastructure/crypto/data-keys.port';
import { UserLookupKeysRepository } from '../../src/foundation/user/repositories/user-lookup-keys.repository';
import { UserRepository } from '../../src/foundation/user/repositories/user.repository';
import {
  UserLookupKey,
  UserLookupKeySchema,
} from '../../src/foundation/user/schemas/user-lookup-key.schema';
import {
  User,
  UserSchema,
} from '../../src/foundation/user/schemas/user.schema';
import { PersonalDataCipher } from '../../src/foundation/user/repositories/personal-data.cipher';

export const USER_DATA_KEY = 'AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM';

/** The user store as UserModule builds it, for a suite with a real MongoDB. */
export const USER_MODELS = [
  { name: User.name, schema: UserSchema },
  { name: UserLookupKey.name, schema: UserLookupKeySchema },
];

export const USER_STORE = [
  UserRepository,
  UserLookupKeysRepository,
  PersonalDataCipher,
  { provide: USER_DATA_KEYS, useValue: new LocalDataKeys(USER_DATA_KEY) },
];
