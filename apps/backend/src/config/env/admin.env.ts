import * as Joi from 'joi';
import { httpEnv } from './http.env';
import { keysToken } from './rules';

/** The admin edge: what the console reaches. */
export const adminEnv = {
  // Admin RPC listener (tropis.<domain>.admin.v1). Its own port, so a network
  // rule can keep it off the internet.
  RPC_ADMIN_PORT: Joi.number().default(50071),
  // The console calls it from the browser, from the same origins.
  CORS_ORIGIN: httpEnv.CORS_ORIGIN,
  // Sent to the keys service: issues partner API keys and cannot sign a token.
  KEYS_ADMIN_TOKEN: keysToken('KEYS_ADMIN_TOKEN'),
} satisfies Joi.SchemaMap;
