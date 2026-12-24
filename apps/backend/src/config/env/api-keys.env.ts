import * as Joi from 'joi';
import { KEY_32_BYTES, whereHeld } from './rules';

/**
 * Partner API keys: the public role checks requests signed with them, the
 * admin role issues them.
 */
export const apiKeysEnv = {
  // Encrypts the partner API key secrets the registry stores
  // (foundation/api-keys; docs/api-conventions.md, request signing).
  API_KEY_SEAL_KEY: whereHeld(KEY_32_BYTES, 'API_KEY_SEAL_KEY'),
  // The key before the last rotation: opens secrets sealed with it.
  API_KEY_SEAL_KEY_PREVIOUS: KEY_32_BYTES.allow('').optional(),
} satisfies Joi.SchemaMap;
