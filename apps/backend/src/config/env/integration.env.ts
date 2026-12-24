import * as Joi from 'joi';
import { connection } from './rules';

/** What the worker keeps up to date and the admin role reads: workflows, Postgres (vectors), search, the graph. */
export const integrationEnv = {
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
  // TLS to Temporal; the server certificate is always verified, against
  // TEMPORAL_TLS_CA (PEM, `\n` escapes allowed) when set. An API key is a
  // bearer token, so it is refused without TLS.
  TEMPORAL_TLS: Joi.string()
    .valid('true', 'false')
    .default('false')
    .when('TEMPORAL_API_KEY', {
      is: Joi.string().min(1).required(),
      then: Joi.valid('true').required().messages({
        'any.only': 'TEMPORAL_API_KEY needs TEMPORAL_TLS=true',
        'any.required': 'TEMPORAL_API_KEY needs TEMPORAL_TLS=true',
      }),
    }),
  TEMPORAL_TLS_CA: Joi.string().optional().allow(''),
  TEMPORAL_API_KEY: Joi.string().optional().allow(''),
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
  // Off by default: the graph server is an optional compose profile.
  GRAPH_ADAPTER: Joi.string().valid('neo4j', 'disabled').default('disabled'),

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
} satisfies Joi.SchemaMap;
