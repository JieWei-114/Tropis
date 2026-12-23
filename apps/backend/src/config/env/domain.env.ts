import * as Joi from 'joi';
import { connection, inProduction } from './rules';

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

/** What every role that runs domain code needs: the documents store, analytics reads, coordination on Redis, sign-up limits. */
export const domainEnv = {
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

  // Outbox: days a dispatched or skipped row is kept before it is deleted.
  OUTBOX_RETENTION_DAYS: Joi.number().integer().min(1).default(7),

  // Capability adapters (src/infrastructure/<capability>/). `disabled` makes
  // every call throw CapabilityDisabledError and reports health `disabled`.
  CACHE_ADAPTER: Joi.string().valid('redis', 'disabled').default('redis'),
  RATE_LIMIT_ADAPTER: Joi.string().valid('redis', 'disabled').default('redis'),
  DEDUP_ADAPTER: Joi.string().valid('redis', 'disabled').default('redis'),
  // `local` delivers only to sockets of the publishing process (single node).
  REALTIME_ADAPTER: Joi.string().valid('redis', 'local').default('redis'),
  OLAP_ADAPTER: Joi.string()
    .valid('clickhouse', 'disabled')
    .default('clickhouse'),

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

  // Self sign-up (UserService/SignUp without a token): per client address
  // and per tenant, in one window.
  SIGNUP_RATE_LIMIT_IP: Joi.number().integer().min(1).default(10),
  SIGNUP_RATE_LIMIT_TENANT: Joi.number().integer().min(1).default(200),
  SIGNUP_RATE_LIMIT_WINDOW_S: Joi.number().integer().min(1).default(3600),
} satisfies Joi.SchemaMap;
