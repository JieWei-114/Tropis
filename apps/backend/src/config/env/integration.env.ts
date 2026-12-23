import * as Joi from 'joi';
import { connection } from './rules';

/** The stores and brokers the public role writes to and the worker processes: messaging, workflows, Postgres, search. */
export const integrationEnv = {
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
  WORKFLOW_ADAPTER: Joi.string()
    .valid('temporal', 'disabled')
    .default('temporal'),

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
  VECTOR_ADAPTER: Joi.string()
    .valid('pgvector', 'disabled')
    .default('pgvector'),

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
  SEARCH_ADAPTER: Joi.string()
    .valid('elasticsearch', 'disabled')
    .default('elasticsearch'),

  // Elasticsearch
  ELASTICSEARCH_NODE: connection(
    Joi.string(),
    'http://localhost:9200',
    'the Elasticsearch URL',
    { key: 'SEARCH_ADAPTER', is: 'elasticsearch' },
  ),
  ELASTICSEARCH_USERNAME: Joi.string().optional().allow(''),
  ELASTICSEARCH_PASSWORD: Joi.string().optional().allow(''),
} satisfies Joi.SchemaMap;
