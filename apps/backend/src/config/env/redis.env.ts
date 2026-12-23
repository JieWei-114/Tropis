import * as Joi from 'joi';
import { connection } from './rules';

/** The Redis connections. */
export const redisEnv = {
  // Redis: two connections (D-23, connections/redis/redis.constants.ts).
  // State (kv, lock, ratelimit, dedup, job queues) must not evict and, in
  // production, persists on its own instance; cache (read cache, realtime
  // pub/sub) may evict. Each REDIS_STATE_* / REDIS_CACHE_* key left unset
  // takes the REDIS_* value, so one instance serves both in development.
  REDIS_HOST: connection(Joi.string(), 'localhost', 'the Redis host name'),
  REDIS_PORT: Joi.number().default(6379),
  // ACL user; unset means Redis's `default` user.
  REDIS_USERNAME: Joi.string().optional().allow(''),
  REDIS_PASSWORD: Joi.string().optional().allow(''),
  // TLS to Redis; the server certificate is always verified, against
  // REDIS_TLS_CA (PEM, `\n` escapes allowed) when set.
  REDIS_TLS: Joi.string().valid('true', 'false').default('false'),
  REDIS_TLS_CA: Joi.string().optional().allow(''),
  // Empty counts as unset (.empty('')): ESO writes every key it maps, and an
  // empty REDIS_STATE_PASSWORD must mean "the REDIS_PASSWORD", not "none".
  REDIS_STATE_HOST: Joi.string().empty('').default(Joi.ref('REDIS_HOST')),
  REDIS_STATE_PORT: Joi.number().empty('').default(Joi.ref('REDIS_PORT')),
  REDIS_STATE_USERNAME: Joi.string()
    .empty('')
    .default(Joi.ref('REDIS_USERNAME')),
  REDIS_STATE_TLS: Joi.string()
    .valid('true', 'false')
    .empty('')
    .default(Joi.ref('REDIS_TLS')),
  REDIS_STATE_PASSWORD: Joi.string()
    .empty('')
    .default(Joi.ref('REDIS_PASSWORD')),
  REDIS_CACHE_HOST: Joi.string().empty('').default(Joi.ref('REDIS_HOST')),
  REDIS_CACHE_PORT: Joi.number().empty('').default(Joi.ref('REDIS_PORT')),
  REDIS_CACHE_USERNAME: Joi.string()
    .empty('')
    .default(Joi.ref('REDIS_USERNAME')),
  REDIS_CACHE_TLS: Joi.string()
    .valid('true', 'false')
    .empty('')
    .default(Joi.ref('REDIS_TLS')),
  REDIS_CACHE_PASSWORD: Joi.string()
    .empty('')
    .default(Joi.ref('REDIS_PASSWORD')),
} satisfies Joi.SchemaMap;
