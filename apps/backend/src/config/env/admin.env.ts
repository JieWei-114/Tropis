import * as Joi from 'joi';
import { edgeEnv } from './edge.env';

/** The admin edge: what the console reaches. */
export const adminEnv = {
  // Admin RPC listener (tropis.<domain>.admin.v1). Its own port, so a network
  // rule can keep it off the internet.
  RPC_ADMIN_PORT: Joi.number().default(50071),
  // The console calls it from the browser, from the same origins.
  CORS_ORIGIN: edgeEnv.CORS_ORIGIN,
} satisfies Joi.SchemaMap;
