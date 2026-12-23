import * as Joi from 'joi';
import {
  DEFAULT_CORS_ORIGIN,
  DEFAULT_NATIVE_OAUTH_REDIRECT,
  isNativeCallbackUrl,
  nativeOAuthRedirectList,
} from './cors.constants';
import { DEV_SECRETS } from './dev-secrets.constants';

const TENANT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

/** NODE_ENV values whose connection defaults point at the local stack. */
export const LOCAL_ENVS = ['development', 'test'] as const;

/**
 * A connection setting or credential. Development and test fall back to
 * the local stack (`local`); any other NODE_ENV must set it, so a deployed
 * pod never connects to localhost, or with a committed credential, because
 * a key was left out. `usedWhen` limits that to deployments whose adapter
 * selection needs the key; one that does not may leave it out (`unused`).
 * `shape` is what the error message asks for.
 */
function connection(
  schema: Joi.Schema,
  local: Joi.Reference | string,
  shape: string,
  usedWhen?: { key: string; is: Joi.SchemaLike },
  unused?: string,
): Joi.AlternativesSchema {
  const required = schema.required().messages({
    'any.required': `{{#label}} is required outside development and test: ${shape}`,
  });
  const optional =
    unused === undefined ? schema.optional() : schema.default(unused);
  return Joi.when('NODE_ENV', {
    is: Joi.valid(...LOCAL_ENVS),
    then: schema.default(local),
    otherwise: usedWhen
      ? Joi.when(usedWhen.key, {
          is: usedWhen.is,
          then: required,
          otherwise: optional,
        })
      : required,
  });
}

/**
 * A MongoDB connection string. Not Joi's `uri()`: a replica set lists its
 * hosts separated by commas (`mongodb://m1:27017,m2:27017/db`), which a URL
 * parser rejects, so the 3-node set production runs could not boot.
 */
const mongoUri = Joi.string().pattern(
  /^mongodb(\+srv)?:\/\/[^\s/?#]+(\/[^\s?#]*)?(\?[^\s#]*)?$/,
  'mongodb URI',
);

/** authMechanism values that authenticate without a password in the URI. */
const PASSWORDLESS_MONGO_AUTH = ['MONGODB-X509', 'MONGODB-AWS', 'MONGODB-OIDC'];

/**
 * Whether a MongoDB URI authenticates: it carries credentials (`user@` or
 * `user:password@` before the hosts) or names a passwordless mechanism. A
 * regex, not `new URL`: a replica-set URI lists hosts separated by commas,
 * which the URL parser rejects.
 */
export function mongoUriAuthenticates(uri: string): boolean {
  if (/^mongodb(\+srv)?:\/\/[^/?#]+@/.test(uri)) return true;
  const mechanism = /[?&]authMechanism=([^&#]+)/i.exec(uri)?.[1] ?? '';
  return PASSWORDLESS_MONGO_AUTH.includes(mechanism.toUpperCase());
}

const authenticatingMongoUri = mongoUri
  .custom((value: string, helpers) =>
    mongoUriAuthenticates(value) ? value : helpers.error('mongo.noAuth'),
  )
  .messages({
    'mongo.noAuth':
      'MONGODB_URI has no credentials: production needs an authenticating URI (user:password@host, or authMechanism=MONGODB-X509 / MONGODB-AWS / MONGODB-OIDC); ALLOW_DEV_SECRETS=true accepts one without on a throwaway dev cluster only',
  });

const devSecretMessage = (key: string) =>
  `${key} is a development placeholder committed to the repository; set a real secret (ALLOW_DEV_SECRETS=true accepts it on a throwaway dev cluster only)`;

/**
 * `strict` when NODE_ENV=production, unless the deployment opts in as a dev
 * cluster with ALLOW_DEV_SECRETS=true; `schema` otherwise.
 */
function inProduction(
  schema: Joi.Schema,
  strict: Joi.Schema,
): Joi.AlternativesSchema {
  return Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.when('ALLOW_DEV_SECRETS', {
      is: true,
      then: schema,
      otherwise: strict,
    }),
    otherwise: schema,
  });
}

/**
 * A secret that must not be one of the repository's development placeholders
 * (dev-secrets.constants.ts) in production.
 */
function notCommitted(
  schema: Joi.StringSchema,
  key: keyof typeof DEV_SECRETS,
): Joi.AlternativesSchema {
  return inProduction(
    schema,
    schema
      .invalid(...DEV_SECRETS[key])
      .messages({ 'any.invalid': devSecretMessage(key) }),
  );
}

const API_KEYS_MAP = Joi.object().pattern(
  Joi.string(),
  Joi.object({
    secret: Joi.string().min(1).required(),
    tenantId: Joi.string().pattern(TENANT_ID_PATTERN).required(),
  }),
);

/** The API_KEYS JSON map; in production no key may use a committed secret. */
function apiKeysSchema(production: boolean): Joi.StringSchema {
  return Joi.string()
    .default('{}')
    .custom((value: string, helpers) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(value);
      } catch {
        return helpers.error('any.invalid');
      }
      const { error } = API_KEYS_MAP.validate(parsed);
      if (error) return helpers.error('any.invalid');
      const committed: readonly string[] = DEV_SECRETS.API_KEYS;
      const secrets = Object.values(
        parsed as Record<string, { secret: string }>,
      );
      if (production && secrets.some((k) => committed.includes(k.secret))) {
        return helpers.error('apiKeys.devSecret');
      }
      return value;
    }, 'API key map validation')
    .messages({ 'apiKeys.devSecret': devSecretMessage('API_KEYS') });
}

/** A caller name in SERVICE_CALLER_TOKENS: a service name as logged. */
const SERVICE_CALLER_NAME = /^[a-z][a-z0-9-]{0,62}$/;

/** One SERVICE_CALLER_TOKENS entry with its tenants (A-011). */
const SERVICE_CALLER_ENTRY = Joi.object({
  token: Joi.string().min(32).required(),
  tenants: Joi.alternatives(
    Joi.string().valid('*'),
    Joi.array().items(Joi.string().pattern(TENANT_ID_PATTERN)).min(1).unique(),
  ).required(),
});

/**
 * The SERVICE_CALLER_TOKENS JSON map, one entry per internal caller:
 * `{"<caller>": {"token": "<token>", "tenants": ["<tenant>", ...] | "*"}}`.
 * Tokens are at least 32 characters and distinct; in production none may be
 * a committed placeholder, and every caller must list its tenants: the
 * legacy `"<caller>": "<token>"` form (any tenant) is accepted only outside
 * production.
 */
function serviceCallerTokensSchema(production: boolean): Joi.StringSchema {
  return Joi.string()
    .allow('')
    .default('')
    .custom((value: string, helpers) => {
      if (!value) return value;
      let parsed: unknown;
      try {
        parsed = JSON.parse(value);
      } catch {
        return helpers.error('serviceCallers.shape');
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return helpers.error('serviceCallers.shape');
      }
      const entries = Object.entries(parsed as Record<string, unknown>);
      const valid = entries.every(
        ([name, entry]) =>
          SERVICE_CALLER_NAME.test(name) &&
          (typeof entry === 'string'
            ? entry.length >= 32
            : !SERVICE_CALLER_ENTRY.validate(entry).error),
      );
      if (!valid) return helpers.error('serviceCallers.shape');
      if (production && entries.some(([, e]) => typeof e === 'string')) {
        return helpers.error('serviceCallers.unbound');
      }
      const tokens = entries.map(([, entry]) =>
        typeof entry === 'string' ? entry : (entry as { token: string }).token,
      );
      if (new Set(tokens).size !== tokens.length) {
        return helpers.error('serviceCallers.duplicate');
      }
      const committed: readonly string[] = DEV_SECRETS.SERVICE_TOKEN;
      if (production && tokens.some((t) => committed.includes(t))) {
        return helpers.error('serviceCallers.devSecret');
      }
      return value;
    }, 'service caller token map validation')
    .messages({
      // No braces in these messages: Joi reads {...} as a template variable.
      'serviceCallers.shape':
        'SERVICE_CALLER_TOKENS must be a JSON object mapping each caller name (lower-case kebab-case) to an object with "token" (at least 32 characters, distinct) and "tenants" (a list of tenant ids, or "*")',
      'serviceCallers.unbound':
        'SERVICE_CALLER_TOKENS gives a caller only a token, which may act for any tenant; in production give each caller an object with "token" and "tenants" (a list of tenant ids; "*" only for a caller that works across tenants)',
      'serviceCallers.duplicate':
        'SERVICE_CALLER_TOKENS gives two callers the same token; each caller needs its own',
      'serviceCallers.devSecret': devSecretMessage('SERVICE_CALLER_TOKENS'),
    });
}

// Validated on startup — app refuses to start if required vars are missing or invalid.
// This catches misconfigured deployments immediately instead of failing at runtime.
export const envValidationSchema = Joi.object({
  // HTTP
  PORT: Joi.number().default(3100),
  // Public RPC listener (Connect, gRPC and gRPC-Web on one port).
  RPC_PUBLIC_PORT: Joi.number().default(50051),
  // Internal RPC tier listener (tropis.<domain>.internal.v1) — separate port so
  // exposure is decided at the network layer; ClusterIP-only in production.
  RPC_INTERNAL_PORT: Joi.number().default(50061),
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
  // Ops listener on every role: /livez, /readyz, /metrics. Never exposed
  // through the ingress.
  OPS_PORT: Joi.number().integer().min(0).max(65535).default(9464),
  // Read raw by roles/shared/bootstrap.ts before configuration loads (it
  // warns on an invalid value and uses its default); validated here too, so
  // a typo still stops the boot that reaches validation.
  // Hard deadline of a whole shutdown (default 55 s worker, 20 s others).
  SHUTDOWN_TIMEOUT_MS: Joi.number().integer().min(1).optional(),
  // Longest a boot may take before the process exits (default 150 s).
  BOOT_TIMEOUT_MS: Joi.number().integer().min(1).optional(),
  // Required: with no default, a pod that forgot it would run as development
  // (Swagger, reflection, insecure cookies, local fallbacks).
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .required()
    .messages({
      'any.required': 'NODE_ENV is required: development, test or production',
    }),
  // gRPC server reflection (grpcurl/grpcui schema discovery). Reflection
  // reveals the full API schema — auto-on outside production, explicit
  // opt-in (GRPC_REFLECTION=true) required in production. Gating rationale:
  // config/grpc-reflection.ts.
  GRPC_REFLECTION: Joi.boolean().default(false),
  // A comma-separated list of WEB origins. The packaged clients' origins are
  // constants appended in cors.constants.ts, not configuration.
  CORS_ORIGIN: connection(
    Joi.string()
      .custom((value: string, helpers) => {
        const parts = value
          .split(',')
          .map((v) => v.trim())
          .filter(Boolean);
        if (!parts.length) return helpers.error('any.invalid');
        for (const part of parts) {
          const { error } = Joi.string().uri().validate(part);
          if (error) return helpers.error('any.invalid');
        }
        return value;
      })
      .messages({
        'any.invalid':
          'CORS_ORIGIN must be a comma-separated list of absolute URLs',
      }),
    DEFAULT_CORS_ORIGIN,
    'a comma-separated list of absolute URLs (the console origins)',
  ),
  LOG_LEVEL: Joi.string()
    .valid('trace', 'debug', 'info', 'warn', 'error')
    .default('info'),
  // `json` writes one JSON record per line outside production too (read
  // before configuration loads, from the environment only).
  LOG_FORMAT: Joi.string().optional().allow(''),

  // Production refuses the secret values committed to this repository
  // (dev-secrets.constants.ts) unless this is set: the dev and local-kind
  // overlays only, never staging or prod.
  ALLOW_DEV_SECRETS: Joi.boolean().default(false),

  // Auth — no default for JWT_SECRET: forces an explicit value in every environment
  JWT_SECRET: notCommitted(Joi.string().min(32).required(), 'JWT_SECRET'),
  JWT_EXPIRES_IN: Joi.string().default('15m'),
  // Secure flag of the refresh cookie; default: on unless NODE_ENV is
  // development or test.
  COOKIE_SECURE: Joi.boolean().optional(),
  OAUTH_TENANT_ID: Joi.string().pattern(TENANT_ID_PATTERN).allow('').optional(),
  // Custom-scheme URLs an OAuth sign-in may return a native shell to
  // (comma-separated, exact match; empty disables native OAuth).
  NATIVE_OAUTH_REDIRECTS: Joi.string()
    .allow('')
    .default(DEFAULT_NATIVE_OAUTH_REDIRECT)
    .custom((value: string, helpers) =>
      nativeOAuthRedirectList(value).every(isNativeCallbackUrl)
        ? value
        : helpers.error('any.invalid'),
    )
    .messages({
      'any.invalid':
        'NATIVE_OAUTH_REDIRECTS must be comma-separated custom-scheme URLs without a fragment (e.g. tropis://auth/callback)',
    }),

  // OAuth providers — a provider without both client values answers its
  // routes with OAUTH_NOT_CONFIGURED (501).
  GOOGLE_CLIENT_ID: Joi.string().allow('').default(''),
  GOOGLE_CLIENT_SECRET: Joi.string().allow('').default(''),
  GOOGLE_CALLBACK_URL: connection(
    Joi.string().uri().allow(''),
    'http://localhost:3100/api/auth/google/callback',
    'the absolute URL of /api/auth/google/callback',
    { key: 'GOOGLE_CLIENT_ID', is: Joi.string().min(1) },
    '',
  ),
  GITHUB_CLIENT_ID: Joi.string().allow('').default(''),
  GITHUB_CLIENT_SECRET: Joi.string().allow('').default(''),
  GITHUB_CALLBACK_URL: connection(
    Joi.string().uri().allow(''),
    'http://localhost:3100/api/auth/github/callback',
    'the absolute URL of /api/auth/github/callback',
    { key: 'GITHUB_CLIENT_ID', is: Joi.string().min(1) },
    '',
  ),

  // Self sign-up (UserService/Create without a token): per client address
  // and per tenant, in one window.
  SIGNUP_RATE_LIMIT_IP: Joi.number().integer().min(1).default(10),
  SIGNUP_RATE_LIMIT_TENANT: Joi.number().integer().min(1).default(200),
  SIGNUP_RATE_LIMIT_WINDOW_S: Joi.number().integer().min(1).default(3600),

  // Request signing (docs/api-conventions.md) — JSON map
  // { keyId: { secret, tenantId } }; a signed request acts for its key's
  // tenant. Default '{}' disables the signed tier; may come from Vault.
  API_KEYS: inProduction(apiKeysSchema(false), apiKeysSchema(true)),

  // The backend's own service identity (docs/api-conventions.md): sent to
  // the signing service, and the internal tier's single accepted caller
  // (`shared`) while SERVICE_CALLER_TOKENS is empty. A role that opens the
  // internal listener refuses to start with neither set. Required (at least
  // 32 characters, as the signing service demands) with
  // SIGNING_ADAPTER=native. Production = mTLS/SPIFFE.
  SERVICE_TOKEN: Joi.when('SIGNING_ADAPTER', {
    is: 'native',
    then: notCommitted(Joi.string().min(32).required(), 'SERVICE_TOKEN'),
    otherwise: notCommitted(
      Joi.string().allow('').default(''),
      'SERVICE_TOKEN',
    ),
  }).messages({
    'any.required':
      'SERVICE_TOKEN is required with SIGNING_ADAPTER=native: the signing service answers only callers that send it',
    'string.min':
      'SERVICE_TOKEN must be at least 32 characters (the signing service rejects a shorter one)',
  }),
  // Internal tier callers, one token and one tenant list each
  // (serviceCallerTokensSchema), so the access log names the caller, one
  // caller is revoked alone and none reads a tenant outside its list. When
  // set, the internal tier accepts only these (not SERVICE_TOKEN).
  SERVICE_CALLER_TOKENS: inProduction(
    serviceCallerTokensSchema(false),
    serviceCallerTokensSchema(true),
  ),

  // Key of the email hashes in logs (redaction.ts hashEmail), at least 32
  // characters; required in production, where a committed value is refused.
  // Changing it changes every hash, so a log search spans one key.
  LOG_HASH_KEY: inProduction(
    Joi.string().min(32).allow('').optional(),
    Joi.string()
      .min(32)
      .required()
      .invalid(...DEV_SECRETS.LOG_HASH_KEY)
      .messages({
        'any.required':
          'LOG_HASH_KEY is required in production: the key of the email hashes in logs (at least 32 characters)',
        'any.invalid': devSecretMessage('LOG_HASH_KEY'),
      }),
  ),

  // Days a deleted account keeps its personal data before the daily job
  // anonymizes it (UserRetentionJob). Unset: never, which is the default on
  // purpose: anonymizing is irreversible, so each environment turns it on
  // with a decided period (docs/deployment.md#data-retention).
  DELETED_USER_RETENTION_DAYS: Joi.number().integer().min(1).optional(),

  // MongoDB. In production the URI must authenticate (mongoUriAuthenticates):
  // a Mongo with auth off lets anything that reaches it read and write every
  // tenant's data.
  MONGODB_URI: connection(
    inProduction(mongoUri, authenticatingMongoUri),
    'mongodb://localhost:27017/tropis',
    'a mongodb:// or mongodb+srv:// URI',
  ),
  // Connections per process; at least RPC_MAX_IN_FLIGHT, so every call a
  // listener admits can hold one. The pool opens connections on demand.
  MONGODB_MAX_POOL_SIZE: Joi.number().integer().min(1).default(256),
  // Longest a query waits for a pool connection before it fails, so an
  // exhausted pool sheds load instead of queueing every caller.
  MONGODB_WAIT_QUEUE_TIMEOUT_MS: Joi.number().integer().min(1).default(1000),

  // Redis: two connections (D-23, connections/redis/redis.constants.ts).
  // State (kv, lock, ratelimit, dedup, job queues) must not evict and, in
  // production, persists on its own instance; cache (read cache, realtime
  // pub/sub) may evict. Each REDIS_STATE_* / REDIS_CACHE_* key left unset
  // takes the REDIS_* value, so one instance serves both in development.
  REDIS_HOST: connection(Joi.string(), 'localhost', 'the Redis host name'),
  REDIS_PORT: Joi.number().default(6379),
  REDIS_PASSWORD: Joi.string().optional().allow(''),
  // Empty counts as unset (.empty('')): ESO writes every key it maps, and an
  // empty REDIS_STATE_PASSWORD must mean "the REDIS_PASSWORD", not "none".
  REDIS_STATE_HOST: Joi.string().empty('').default(Joi.ref('REDIS_HOST')),
  REDIS_STATE_PORT: Joi.number().empty('').default(Joi.ref('REDIS_PORT')),
  REDIS_STATE_PASSWORD: Joi.string()
    .empty('')
    .default(Joi.ref('REDIS_PASSWORD')),
  REDIS_CACHE_HOST: Joi.string().empty('').default(Joi.ref('REDIS_HOST')),
  REDIS_CACHE_PORT: Joi.number().empty('').default(Joi.ref('REDIS_PORT')),
  REDIS_CACHE_PASSWORD: Joi.string()
    .empty('')
    .default(Joi.ref('REDIS_PASSWORD')),

  // Keyspace (src/common/keyspace) — the {app}:{env} prefix of every cache,
  // kv, lock, ratelimit and dedup key. KEYSPACE_ENV defaults to NODE_ENV.
  KEYSPACE_APP: Joi.string()
    .pattern(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/)
    .default('tropis'),
  // Required outside development and test: two deployments that share a
  // Redis must not share a prefix, and NODE_ENV (production for staging and
  // prod alike) cannot tell them apart.
  KEYSPACE_ENV: connection(
    Joi.string().pattern(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/),
    Joi.ref('NODE_ENV'),
    "this deployment's name in lower-case kebab-case, e.g. staging",
  ),

  // Capability adapters (src/infrastructure/<capability>/). `disabled` makes
  // every call throw CapabilityDisabledError and reports health `disabled`.
  CACHE_ADAPTER: Joi.string().valid('redis', 'disabled').default('redis'),
  KV_ADAPTER: Joi.string()
    .valid('redis', 'aerospike', 'disabled')
    .default('redis'),
  LOCK_ADAPTER: Joi.string().valid('redis', 'disabled').default('redis'),
  RATE_LIMIT_ADAPTER: Joi.string().valid('redis', 'disabled').default('redis'),
  DEDUP_ADAPTER: Joi.string().valid('redis', 'disabled').default('redis'),
  // Off by default: the graph server is an optional compose profile.
  GRAPH_ADAPTER: Joi.string().valid('neo4j', 'disabled').default('disabled'),
  // `local` delivers only to sockets of the publishing process (single node).
  REALTIME_ADAPTER: Joi.string().valid('redis', 'local').default('redis'),
  // The one engine that writes analytics events to OLAP: `node` (the
  // AnalyticsProcessor) or `flink` (services/flink).
  STREAM_ENGINE: Joi.string().valid('node', 'flink').default('node'),
  VECTOR_ADAPTER: Joi.string()
    .valid('pgvector', 'disabled')
    .default('pgvector'),
  SEARCH_ADAPTER: Joi.string()
    .valid('elasticsearch', 'disabled')
    .default('elasticsearch'),
  OLAP_ADAPTER: Joi.string()
    .valid('clickhouse', 'disabled')
    .default('clickhouse'),
  // `s3`: any S3-compatible store. `minio` is its former name, still
  // accepted and read as `s3` so existing deployments keep working.
  // (replace runs before the valid() check, which would otherwise end
  // validation on `minio` before any later rule could rename it).
  OBJECTS_ADAPTER: Joi.string()
    .replace(/^minio$/, 's3')
    .valid('s3', 'disabled')
    .default('s3'),
  WORKFLOW_ADAPTER: Joi.string()
    .valid('temporal', 'disabled')
    .default('temporal'),
  // `env` (the default) reads secrets from the environment only; encrypt()
  // then returns null and callers redact instead of storing plaintext.
  // `vault` adds SecretsPort on Vault (Transit, dynamic credentials) and, in
  // development only, fills unset keys from Vault KV (vault-env-loader.ts);
  // production's static secrets come from External Secrets Operator.
  SECRETS_ADAPTER: Joi.string().valid('vault', 'env').default('env'),
  // Vault (SECRETS_ADAPTER=vault). Authentication: VAULT_ROLE_ID +
  // VAULT_SECRET_ID (AppRole), else VAULT_TOKEN. Read before validation,
  // from the environment only.
  VAULT_ADDR: Joi.string().uri().optional().allow(''),
  VAULT_TOKEN: Joi.string().optional().allow(''),
  VAULT_ROLE_ID: Joi.string().optional().allow(''),
  VAULT_SECRET_ID: Joi.string().optional().allow(''),
  VAULT_SECRET_PATH: Joi.string().default('secret/data/tropis'),
  // `log` writes each message to the log instead of sending it (development).
  MAIL_ADAPTER: Joi.string().valid('smtp', 'log').default('smtp'),
  // `native` verifies signatures through the signing service (services/rust/signing),
  // which must be configured with the same API_KEYS and SERVICE_TOKEN.
  SIGNING_ADAPTER: Joi.string()
    .valid('inprocess', 'native')
    .default('inprocess'),
  SIGNING_SERVICE_URL: connection(
    Joi.string().uri(),
    'http://localhost:50052',
    'the signing service URL',
    { key: 'SIGNING_ADAPTER', is: 'native' },
  ),

  // Neo4j (used when GRAPH_ADAPTER=neo4j)
  NEO4J_URI: connection(
    Joi.string(),
    'bolt://localhost:7687',
    'a bolt:// or neo4j:// URI',
    { key: 'GRAPH_ADAPTER', is: 'neo4j' },
  ),
  NEO4J_USER: connection(Joi.string(), 'neo4j', 'the Neo4j user', {
    key: 'GRAPH_ADAPTER',
    is: 'neo4j',
  }),
  NEO4J_PASSWORD: Joi.string().optional().allow(''),

  // ClickHouse
  CLICKHOUSE_HOST: connection(
    Joi.string(),
    'http://localhost:8123',
    'the ClickHouse HTTP URL',
    { key: 'OLAP_ADAPTER', is: 'clickhouse' },
  ),
  CLICKHOUSE_USER: connection(Joi.string(), 'default', 'the ClickHouse user', {
    key: 'OLAP_ADAPTER',
    is: 'clickhouse',
  }),
  CLICKHOUSE_PASSWORD: Joi.string().optional().allow(''),
  CLICKHOUSE_DATABASE: Joi.string().default('logs'),
  // Open sockets of the ClickHouse client. Every analytics and tracking
  // message holds one insert until the async-insert flush, so it covers both
  // subscriptions' MESSAGING_CONSUMER_CONCURRENCY plus the dashboard reads.
  CLICKHOUSE_MAX_OPEN_CONNECTIONS: Joi.number().integer().min(1).default(40),

  // Messaging — selects the MessagingPort adapter (src/infrastructure/messaging/).
  // Adding a broker means implementing the port, registering it in
  // messaging.module.ts and adding its name to the valid() list here.
  MESSAGING_ADAPTER: Joi.string()
    .valid('pulsar', 'kafka', 'disabled')
    .default('pulsar'),
  // Redelivery of a failed message: the delay doubles from the base up to
  // the ceiling, then it is dead-lettered. A dependency outage is retried at
  // the same pace without spending redeliveries (messaging.port.ts).
  MESSAGING_MAX_REDELIVERIES: Joi.number().integer().min(0).default(10),
  MESSAGING_REDELIVERY_DELAY_MS: Joi.number().integer().min(100).default(1000),
  MESSAGING_MAX_REDELIVERY_DELAY_MS: Joi.number()
    .integer()
    .min(100)
    .max(50000)
    .default(30000),
  // Messages one subscription settles at once (messaging.port.ts: one at a
  // time per ordering key; Kafka: partitions at once). Throughput of a
  // consumer is about concurrency / handler latency per pod.
  MESSAGING_CONSUMER_CONCURRENCY: Joi.number()
    .integer()
    .min(1)
    .max(256)
    .default(16),

  // Kafka (used when MESSAGING_ADAPTER=kafka) — comma-separated host:port list.
  KAFKA_BROKERS: connection(
    Joi.string(),
    'localhost:9092',
    'a comma-separated host:port list',
    { key: 'MESSAGING_ADAPTER', is: 'kafka' },
  ),
  KAFKA_CLIENT_ID: Joi.string().default('tropis-backend'),

  // Outbox: days a dispatched or skipped row is kept before it is deleted.
  OUTBOX_RETENTION_DAYS: Joi.number().integer().min(1).default(7),

  // Pulsar
  PULSAR_SERVICE_URL: connection(
    Joi.string(),
    'pulsar://localhost:6650',
    'a pulsar:// or pulsar+ssl:// URL',
    { key: 'MESSAGING_ADAPTER', is: 'pulsar' },
  ),
  // `<tenant>/<namespace>` every topic of this deployment lives in. One per
  // environment, so deployments sharing a cluster never read each other's
  // events (a subscription name cannot isolate them: every subscription of
  // a topic receives every message published to it).
  PULSAR_NAMESPACE: connection(
    Joi.string().pattern(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
    'public/default',
    'a <tenant>/<namespace> created for this environment, e.g. tropis/staging',
    { key: 'MESSAGING_ADAPTER', is: 'pulsar' },
  ),

  // Aerospike
  AEROSPIKE_HOSTS: connection(
    Joi.string().pattern(/^[^,:\s]+:\d+(,[^,:\s]+:\d+)*$/),
    'localhost:3000',
    'a comma-separated host:port list',
    { key: 'KV_ADAPTER', is: 'aerospike' },
  ),

  // PostgreSQL + pgvector
  POSTGRES_HOST: connection(Joi.string(), 'localhost', 'the Postgres host', {
    key: 'VECTOR_ADAPTER',
    is: 'pgvector',
  }),
  POSTGRES_PORT: Joi.number().default(5432),
  POSTGRES_USER: connection(Joi.string(), 'tropis', 'the Postgres user', {
    key: 'VECTOR_ADAPTER',
    is: 'pgvector',
  }),
  POSTGRES_PASSWORD: connection(
    Joi.string().allow(''),
    'tropis_dev_password',
    'the Postgres password (empty when the server trusts the client)',
    { key: 'VECTOR_ADAPTER', is: 'pgvector' },
  ),
  POSTGRES_DB: connection(Joi.string(), 'tropis', 'the Postgres database', {
    key: 'VECTOR_ADAPTER',
    is: 'pgvector',
  }),
  // TLS to Postgres; the server certificate is always verified, against
  // POSTGRES_SSL_CA (PEM, `\n` escapes allowed) when set.
  POSTGRES_SSL: Joi.string().valid('true', 'false').default('false'),
  POSTGRES_SSL_CA: Joi.string().optional().allow(''),
  // Where the pool's credentials come from: `static` uses POSTGRES_USER /
  // POSTGRES_PASSWORD; `vault` leases them from the Vault database engine
  // (role tropis-app), fails boot when it cannot, and renews them before
  // the lease ends. Never a silent fallback from one to the other.
  POSTGRES_CREDENTIALS: Joi.string().valid('static', 'vault').default('static'),
  // Pool size, how long a query waits for a pooled connection (fail fast
  // under overload), and server-side limits on one statement and on a
  // transaction left idle (a leaked one would hold its locks).
  POSTGRES_POOL_MAX: Joi.number().integer().min(1).max(500).default(20),
  POSTGRES_CONNECTION_TIMEOUT_MS: Joi.number().integer().min(100).default(1000),
  POSTGRES_STATEMENT_TIMEOUT_MS: Joi.number().integer().min(100).default(10000),
  POSTGRES_IDLE_IN_TRANSACTION_TIMEOUT_MS: Joi.number()
    .integer()
    .min(100)
    .default(10000),
  // Connection retries at boot (a slow-starting Postgres).
  POSTGRES_RETRY_ATTEMPTS: Joi.number().integer().min(0).default(30),
  POSTGRES_RETRY_DELAY: Joi.number().integer().min(0).default(3000),
  // Schema sync from entities. Local experiments only: production schema
  // comes from the migrations.
  TYPEORM_SYNC: Joi.boolean().default(false),

  // Elasticsearch
  ELASTICSEARCH_NODE: connection(
    Joi.string(),
    'http://localhost:9200',
    'the Elasticsearch URL',
    { key: 'SEARCH_ADAPTER', is: 'elasticsearch' },
  ),
  ELASTICSEARCH_USERNAME: Joi.string().optional().allow(''),
  ELASTICSEARCH_PASSWORD: Joi.string().optional().allow(''),

  // S3-compatible object storage (OBJECTS_ADAPTER=s3): AWS S3, R2, GCS
  // interop, or MinIO locally. Formerly S3_*, still read for one release
  // (config/renamed-keys.ts).
  S3_ENDPOINT: connection(Joi.string(), 'localhost', 'the S3 endpoint host', {
    key: 'OBJECTS_ADAPTER',
    is: Joi.valid('s3', 'minio'),
  }),
  S3_PORT: Joi.number().default(9900),
  S3_USE_SSL: Joi.string().valid('true', 'false').default('false'),
  S3_ACCESS_KEY: connection(Joi.string(), 'minioadmin', 'the S3 access key', {
    key: 'OBJECTS_ADAPTER',
    is: Joi.valid('s3', 'minio'),
  }),
  S3_SECRET_KEY: connection(
    Joi.string(),
    'minioadmin123',
    'the S3 secret key',
    { key: 'OBJECTS_ADAPTER', is: Joi.valid('s3', 'minio') },
  ),
  S3_BUCKET: Joi.string().default('app-uploads'),

  // SMTP (Mailpit locally)
  SMTP_HOST: connection(Joi.string(), 'localhost', 'the SMTP relay host', {
    key: 'MAIL_ADAPTER',
    is: 'smtp',
  }),
  SMTP_PORT: Joi.number().default(1025),
  SMTP_USER: Joi.string().optional().allow(''),
  SMTP_PASS: Joi.string().optional().allow(''),
  SMTP_FROM: connection(
    Joi.string(),
    'noreply@tropis.local',
    'the sender address, e.g. noreply@yourdomain.com',
    { key: 'MAIL_ADAPTER', is: 'smtp' },
  ),

  // OpenTelemetry
  OTEL_SERVICE_NAME: Joi.string().default('tropis-backend'),
  // Read by the SDK itself (tracing.ts), before this validation runs. The
  // generic endpoint is a BASE URL: the exporter appends /v1/traces, so a
  // value that already ends in it would export to /v1/traces/v1/traces.
  OTEL_EXPORTER_OTLP_ENDPOINT: Joi.string()
    .uri()
    .pattern(/\/v1\/traces\/?$/, { invert: true })
    .optional()
    .messages({
      'string.pattern.invert.base':
        'OTEL_EXPORTER_OTLP_ENDPOINT is a base URL (the exporter appends /v1/traces); put a full traces URL in OTEL_EXPORTER_OTLP_TRACES_ENDPOINT',
    }),
  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: Joi.string().uri().optional(),
  // parentbased_traceidratio + a ratio in production (overlays/prod); an
  // unsampled request keeps its trace id, so its logs still join up.
  OTEL_TRACES_SAMPLER: Joi.string()
    .valid(
      'always_on',
      'always_off',
      'traceidratio',
      'parentbased_always_on',
      'parentbased_always_off',
      'parentbased_traceidratio',
    )
    .optional(),
  OTEL_TRACES_SAMPLER_ARG: Joi.number().min(0).max(1).optional(),
  SERVICE_VERSION: Joi.string().optional().allow(''),
  SERVICE_ROLE: Joi.string()
    .valid('all', 'public', 'private', 'worker', 'scheduler')
    .optional(),

  // OPA
  OPA_URL: connection(
    Joi.string().uri(),
    'http://localhost:8181',
    'the OPA URL',
  ),
  OPA_TOKEN: notCommitted(Joi.string().optional().allow(''), 'OPA_TOKEN'),

  // Temporal
  TEMPORAL_ADDRESS: connection(
    Joi.string(),
    'localhost:7233',
    'the Temporal frontend host:port',
    { key: 'WORKFLOW_ADAPTER', is: 'temporal' },
  ),
  // One namespace per environment: workflow ids and task queues are only
  // unique inside a namespace.
  TEMPORAL_NAMESPACE: connection(
    Joi.string(),
    'default',
    "this environment's Temporal namespace",
    { key: 'WORKFLOW_ADAPTER', is: 'temporal' },
  ),
  // At most 30 days; the workflow's execution timeout is this plus a margin.
  ONBOARDING_FOLLOWUP_DELAY_MS: Joi.number()
    .integer()
    .min(0)
    .max(30 * 24 * 60 * 60 * 1000)
    .default(30000),

  // Rate limiting. The auth limit is deliberately far tighter than the global
  // one; raise it only where many real sign-ins share one source IP (browser
  // E2E, load tests, a stack behind a single NAT).
  RATE_LIMIT_TTL_MS: Joi.number().integer().min(1000).default(60000),
  RATE_LIMIT_DEFAULT: Joi.number().integer().min(1).default(100),
  RATE_LIMIT_AUTH: Joi.number().integer().min(1).default(10),
  RATE_LIMIT_REFRESH: Joi.number().integer().min(1).default(60),
});
