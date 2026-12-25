import * as Joi from 'joi';
import { connection } from './rules';

/**
 * ClickHouse: the public role reads analytics, the admin role the audit trail,
 * and the worker writes both. No other role holds its password.
 */
export const olapEnv = {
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
} satisfies Joi.SchemaMap;
