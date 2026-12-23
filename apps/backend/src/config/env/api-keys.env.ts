import * as Joi from 'joi';
import { connection, KEY_32_BYTES, notCommitted, whereHeld } from './rules';

/**
 * Partner API keys: the public role checks requests signed with them, the
 * admin role issues them.
 */
export const apiKeysEnv = {
  KEYS_SERVICE_URL: connection(
    Joi.string().uri(),
    'http://localhost:50052',
    'the keys service URL',
    { key: 'KEYS_ADAPTER', is: 'native' },
  ),
  // Sent to the keys service. Whoever holds it can open a session as anyone,
  // so it is its own secret, for the roles below only.
  KEYS_SERVICE_TOKEN: Joi.when('KEYS_ADAPTER', {
    is: 'native',
    then: notCommitted(Joi.string().min(32).required(), 'KEYS_SERVICE_TOKEN'),
    otherwise: Joi.string().allow('').optional(),
  }),

  // Encrypts the partner API key secrets the registry stores
  // (foundation/api-keys; docs/api-conventions.md, request signing).
  API_KEY_SEAL_KEY: whereHeld(KEY_32_BYTES, 'API_KEY_SEAL_KEY'),
  // The key before the last rotation: opens secrets sealed with it.
  API_KEY_SEAL_KEY_PREVIOUS: KEY_32_BYTES.allow('').optional(),
} satisfies Joi.SchemaMap;
