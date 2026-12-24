import * as Joi from 'joi';
import { backgroundEnv } from './background.env';
import { domainEnv } from './domain.env';
import { integrationEnv } from './integration.env';
import { olapEnv } from './olap.env';
import { processEnv } from './process.env';

/**
 * What the migrate job reads (src/roles/migrate). It is no role of a running
 * backend: it starts, changes the schema of the stores that are switched on
 * and ends, with accounts that may do so, which no role has.
 */
export const migrateEnvSchema = Joi.object({
  NODE_ENV: processEnv.NODE_ENV,
  ALLOW_DEV_SECRETS: processEnv.ALLOW_DEV_SECRETS,
  MONGODB_URI: domainEnv.MONGODB_URI,
  OLAP_ADAPTER: olapEnv.OLAP_ADAPTER,
  CLICKHOUSE_HOST: olapEnv.CLICKHOUSE_HOST,
  CLICKHOUSE_USER: olapEnv.CLICKHOUSE_USER,
  CLICKHOUSE_PASSWORD: olapEnv.CLICKHOUSE_PASSWORD,
  VECTOR_ADAPTER: integrationEnv.VECTOR_ADAPTER,
  POSTGRES_HOST: integrationEnv.POSTGRES_HOST,
  POSTGRES_PORT: integrationEnv.POSTGRES_PORT,
  POSTGRES_DB: integrationEnv.POSTGRES_DB,
  POSTGRES_USER: integrationEnv.POSTGRES_USER,
  POSTGRES_PASSWORD: integrationEnv.POSTGRES_PASSWORD,
  POSTGRES_SSL: integrationEnv.POSTGRES_SSL,
  POSTGRES_SSL_CA: integrationEnv.POSTGRES_SSL_CA,
  GRAPH_ADAPTER: backgroundEnv.GRAPH_ADAPTER,
  NEO4J_URI: backgroundEnv.NEO4J_URI,
  NEO4J_USER: backgroundEnv.NEO4J_USER,
  NEO4J_PASSWORD: backgroundEnv.NEO4J_PASSWORD,
}).unknown();
