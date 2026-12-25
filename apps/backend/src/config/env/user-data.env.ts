import * as Joi from 'joi';
import {
  connection,
  inProduction,
  KEY_32_BYTES,
  KEYS_ADAPTER,
  keysToken,
  whereHeld,
} from './rules';

/**
 * Reading user records: names, emails and ages are encrypted with a key per
 * person (foundation/user/repositories/personal-data.cipher.ts).
 */
export const userDataEnv = {
  KEYS_ADAPTER,
  // Tokens, partner secrets and data keys cross it in the clear, so production
  // speaks TLS (with the certificate in MTLS_DIR).
  KEYS_SERVICE_URL: connection(
    Joi.when('KEYS_ADAPTER', {
      is: 'native',
      then: inProduction(
        Joi.string().uri(),
        Joi.string().uri({ scheme: 'https' }).messages({
          'string.uriCustomScheme':
            '{{#label}} must be https:// in production: the keys service is sent secrets',
        }),
      ),
      otherwise: Joi.string().uri(),
    }),
    'http://localhost:50052',
    'the keys service URL',
    { key: 'KEYS_ADAPTER', is: 'native' },
  ),
  // Wraps the key of each person.
  USER_DATA_KEY: whereHeld(KEY_32_BYTES, 'USER_DATA_KEY'),
  // The key before the last rotation: opens what it wrapped.
  USER_DATA_KEY_PREVIOUS: KEY_32_BYTES.allow('').optional(),
  // Sent to the keys service instead: opens user records and nothing else.
  KEYS_DATA_TOKEN: keysToken('KEYS_DATA_TOKEN'),
} satisfies Joi.SchemaMap;
