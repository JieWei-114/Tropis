import * as Joi from 'joi';
import { connection } from './rules';

/**
 * The data platform's history, which only the worker asks (exports). The admin
 * role takes the adapter's name alone, to say where there is none.
 */
export const warehouseEnv = {
  // Off by default: the lake is an optional part of the stack (`make up-lakehouse`).
  WAREHOUSE_ADAPTER: Joi.string()
    .valid('trino', 'disabled')
    .default('disabled'),
  TRINO_URL: connection(
    Joi.string(),
    'http://localhost:8090',
    'the Trino HTTP URL',
    { key: 'WAREHOUSE_ADAPTER', is: 'trino' },
  ),
} satisfies Joi.SchemaMap;
