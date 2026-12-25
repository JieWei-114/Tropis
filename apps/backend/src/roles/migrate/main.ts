import './role';
import '../../env-bootstrap';
import type * as Joi from 'joi';
import { migrateEnvSchema } from '../../config/env/migrate.env';
import {
  mutualTlsFor,
  verifiedTls,
} from '../../infrastructure/connections/tls';
import { clickhouseMigrations } from '../../infrastructure/migrations/adapters/clickhouse-migrations';
import { mongoMigrations } from '../../infrastructure/migrations/adapters/mongo-migrations';
import { neo4jMigrations } from '../../infrastructure/migrations/adapters/neo4j-migrations';
import { postgresMigrations } from '../../infrastructure/migrations/adapters/postgres-migrations';
import {
  migrate,
  type MigrationStore,
} from '../../infrastructure/migrations/migrations';
import { createLogger } from '../../kernel/observability/logger';

/**
 * Brings every database to the schema this release needs, then ends: a Job
 * that each deploy waits for, before the first new pod
 * (infra/k8s/base/backend/job-migrate.yaml).
 *
 *   main.js              apply what is pending
 *   main.js status       list it, change nothing
 *   main.js up <id> …    also apply these, which only an operator may
 */
const OPEN: Record<
  string,
  (
    env: Record<string, string>,
  ) => Promise<MigrationStore> | MigrationStore | undefined
> = {
  mongo: (env) =>
    mongoMigrations(
      env.MONGODB_URI,
      mutualTlsFor(env.MONGODB_URI, env.MTLS_DIR),
    ),
  postgres: (env) =>
    env.VECTOR_ADAPTER === 'pgvector'
      ? postgresMigrations({
          host: env.POSTGRES_HOST,
          port: Number(env.POSTGRES_PORT),
          database: env.POSTGRES_DB,
          user: env.POSTGRES_USER,
          password: env.POSTGRES_PASSWORD,
          ssl:
            env.POSTGRES_SSL === 'true' &&
            verifiedTls(env.POSTGRES_SSL_CA, env.MTLS_DIR),
        })
      : undefined,
  clickhouse: (env) =>
    env.OLAP_ADAPTER === 'clickhouse'
      ? clickhouseMigrations({
          url: env.CLICKHOUSE_HOST,
          tls: mutualTlsFor(env.CLICKHOUSE_HOST, env.MTLS_DIR),
          username: env.CLICKHOUSE_USER,
          password: env.CLICKHOUSE_PASSWORD ?? '',
        })
      : undefined,
  neo4j: (env) =>
    env.GRAPH_ADAPTER === 'neo4j'
      ? neo4jMigrations({
          uri: env.NEO4J_URI,
          user: env.NEO4J_USER,
          password: env.NEO4J_PASSWORD ?? '',
        })
      : undefined,
};

async function main([command = 'up', ...confirmed]: string[]): Promise<void> {
  const { value, error } = migrateEnvSchema.validate(process.env, {
    abortEarly: false,
  }) as
    | { value: Record<string, string>; error?: undefined }
    | { value: undefined; error: Joi.ValidationError };
  if (error) throw error;
  if (command !== 'up' && command !== 'status') {
    throw new Error(`Unknown command ${command}: use up or status`);
  }
  const stores: MigrationStore[] = [];
  try {
    for (const [name, open] of Object.entries(OPEN)) {
      try {
        const store = await open(value);
        if (store) stores.push(store);
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : String(cause);
        throw new Error(`Cannot open ${name}: ${reason}`, { cause });
      }
    }
    if (command === 'up') return await migrate(stores, confirmed);
    for (const store of stores) {
      const { applied, pending, byHand } = await store.status();
      const lines = [
        ...applied.map((id) => `applied  ${id}`),
        ...pending.map((id) => `pending  ${id}`),
        ...byHand.map(({ id, why }) => `by hand  ${id} (${why})`),
      ];
      process.stdout.write(
        `${store.name}\n${lines.map((line) => `  ${line}\n`).join('')}`,
      );
    }
  } finally {
    await Promise.all(stores.map((store) => store.close()));
  }
}

main(process.argv.slice(2)).catch((err: unknown) => {
  createLogger('migrate').error('failed', 'The databases are not ready', err);
  process.exitCode = 1;
});
