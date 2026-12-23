import * as Joi from 'joi';
import { connection, notCommitted, ED25519_KEYS } from './rules';

/** The RPC listeners, and who may call them how often. */
export const rpcEnv = {
  // Unary RPCs one listener runs at once; the next call answers UNAVAILABLE
  // at once (load shedding) instead of queueing for the datastore pools.
  // Keep it at or below what MONGODB_MAX_POOL_SIZE and the other pools can
  // serve before their checkout timeouts.
  RPC_MAX_IN_FLIGHT: Joi.number().integer().min(1).default(256),
  // RPC streams (health Watch, reflection; anonymous on the public listener):
  // how many one listener and one client address hold open, and how long one
  // lives before the server ends it and the client reopens it. Raise the
  // per-address cap if a mesh or load balancer watches health from few
  // addresses. Defaults: STREAM_DEFAULTS (admission.interceptor.ts).
  RPC_MAX_STREAMS: Joi.number().integer().min(1).default(1024),
  RPC_MAX_STREAMS_PER_ADDRESS: Joi.number().integer().min(1).default(32),
  RPC_STREAM_MAX_LIFETIME_MS: Joi.number()
    .integer()
    .min(1000)
    .default(15 * 60_000),
  // gRPC server reflection (grpcurl/grpcui schema discovery). Reflection
  // reveals the full API schema — auto-on outside production, explicit
  // opt-in (GRPC_REFLECTION=true) required in production. Gating rationale:
  // config/grpc-reflection.ts.
  GRPC_REFLECTION: Joi.boolean().default(false),

  // Rate limiting. The auth limit is deliberately far tighter than the global
  // one; raise it only where many real sign-ins share one source IP (browser
  // E2E, load tests, a stack behind a single NAT).
  RATE_LIMIT_TTL_MS: Joi.number().integer().min(1000).default(60000),
  RATE_LIMIT_DEFAULT: Joi.number().integer().min(1).default(100),
  RATE_LIMIT_AUTH: Joi.number().integer().min(1).default(10),
  RATE_LIMIT_REFRESH: Joi.number().integer().min(1).default(60),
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

  // OPA
  OPA_URL: connection(
    Joi.string().uri(),
    'http://localhost:8181',
    'the OPA URL',
  ),
  OPA_TOKEN: notCommitted(Joi.string().optional().allow(''), 'OPA_TOKEN'),
  // Who holds the private keys (infrastructure/crypto/keys-adapter.ts):
  // `local`, this process (JWT_PRIVATE_KEY, AUTH_HMAC_KEY, API_KEY_SEAL_KEY), or
  // `native`, the keys service (services/rust/keys), which needs those three
  // itself and leaves them out of here.
  KEYS_ADAPTER: Joi.string().valid('local', 'native').default('local'),
  // Public keys access tokens may be signed with, comma-separated: what the
  // private role verifies with. The public role adds its own key's; list the
  // next key there before switching to it, and the last one after.
  // With KEYS_ADAPTER=native the public role needs it too: the private key,
  // whose public half it would add, is not in this process.
  JWT_PUBLIC_KEYS: Joi.when('SERVICE_ROLE', {
    switch: [
      { is: 'private', then: ED25519_KEYS.required() },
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
