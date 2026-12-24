import * as Joi from 'joi';
import { parseMinimums } from '../../transport/pipeline/client-version';
import { connection, ED25519_KEYS } from './rules';

/** What every role that lets callers in needs: how often they may call, and who they are. */
export const accessEnv = {
  // Rate limiting. The auth limit is deliberately far tighter than the global
  // one; raise it only where many real sign-ins share one source IP (browser
  // E2E, load tests, a stack behind a single NAT).
  RATE_LIMIT_TTL_MS: Joi.number().integer().min(1000).default(60000),
  RATE_LIMIT_DEFAULT: Joi.number().integer().min(1).default(100),
  RATE_LIMIT_AUTH: Joi.number().integer().min(1).default(10),
  RATE_LIMIT_REFRESH: Joi.number().integer().min(1).default(60),
  // What one tenant's signed-in calls and partner calls may add up to per
  // window, over every transport: its share of a deployment all tenants use.
  RATE_LIMIT_TENANT: Joi.number().integer().min(1).default(6000),
  // The oldest version of each app this deployment works with, e.g.
  // `ios@1.2.0,android@1.2.0,desktop@1.3.0`; an older one is asked to update
  // (transport/pipeline/client-version.ts). Empty: none is refused.
  MIN_CLIENT_VERSIONS: Joi.string()
    .allow('')
    .default('')
    .custom((value: string, helpers) => {
      try {
        parseMinimums(value);
        return value;
      } catch (err) {
        return helpers.message({
          custom: `MIN_CLIENT_VERSIONS: ${(err as Error).message}`,
        });
      }
    }),
  KV_ADAPTER: Joi.string()
    .valid('redis', 'aerospike', 'disabled')
    .default('redis'),

  // Aerospike
  AEROSPIKE_HOSTS: connection(
    Joi.string().pattern(/^[^,:\s]+:\d+(,[^,:\s]+:\d+)*$/),
    'localhost:3000',
    'a comma-separated host:port list',
    { key: 'KV_ADAPTER', is: 'aerospike' },
  ),

  // Who holds the private keys (infrastructure/crypto/keys-adapter.ts):
  // `local`, this process (JWT_PRIVATE_KEY, AUTH_HMAC_KEY, API_KEY_SEAL_KEY), or
  // `native`, the keys service (services/rust/keys), which needs those three
  // itself and leaves them out of here.
  KEYS_ADAPTER: Joi.string().valid('local', 'native').default('local'),
  // Public keys access tokens may be signed with, comma-separated: what the
  // admin, internal and realtime roles verify with. The public role adds its own key's; list the
  // next key there before switching to it, and the last one after.
  // With KEYS_ADAPTER=native the public role needs it too: the private key,
  // whose public half it would add, is not in this process.
  JWT_PUBLIC_KEYS: Joi.when('SERVICE_ROLE', {
    switch: [
      {
        // required(): Joi lets an unset value match any schema, and an unset
        // role is `all`, which has its own key.
        is: Joi.valid('admin', 'internal', 'realtime').required(),
        then: ED25519_KEYS.required(),
      },
      {
        is: Joi.valid('public', 'all'),
        then: Joi.when('KEYS_ADAPTER', {
          is: 'native',
          then: ED25519_KEYS.required(),
          otherwise: ED25519_KEYS.allow('').optional(),
        }),
      },
    ],
    otherwise: ED25519_KEYS.allow('').optional(),
  }),
} satisfies Joi.SchemaMap;
