import type { mongo } from 'mongoose';
import type { Pool, PoolClient } from 'pg';
import { histogram } from '../../kernel/observability/metrics';

export const POOL_WAIT_METRIC = 'tropis_db_pool_wait_seconds';

/**
 * How long work waited for a connection of a database pool. Near zero while
 * the pool has room; it grows before anything fails, when queries are slow or
 * the pool is too small, which the query's own duration does not tell apart.
 * `failed`: none came in time (or none could be opened).
 */
const waited = (pool: 'mongodb' | 'postgres', failed: boolean, ms: number) =>
  histogram(
    POOL_WAIT_METRIC,
    'Time spent waiting for a database pool connection, in seconds',
    ['pool', 'outcome'] as const,
  ).observe({ pool, outcome: failed ? 'failed' : 'ok' }, ms / 1000);

/** The driver times every checkout itself. */
export function measureMongoPool(client: mongo.MongoClient): void {
  client.on('connectionCheckedOut', ({ durationMS }) =>
    waited('mongodb', false, durationMS),
  );
  client.on('connectionCheckOutFailed', ({ durationMS }) =>
    waited('mongodb', true, durationMS),
  );
}

type Callback = Parameters<Pool['connect']>[0];

/** node-postgres does not, and `query` takes its connection by `connect` too. */
export function measurePostgresPool(pool: Pool): void {
  const connect = pool.connect.bind(pool) as {
    (): Promise<PoolClient>;
    (callback: Callback): void;
  };
  const timed = (callback?: Callback): Promise<PoolClient> | void => {
    const started = performance.now();
    const done = (err: unknown) =>
      waited('postgres', Boolean(err), performance.now() - started);
    if (callback) {
      return connect((err, client, release) => {
        done(err);
        callback(err, client, release);
      });
    }
    const client = connect();
    client.then(() => done(null), done);
    return client;
  };
  pool.connect = timed as Pool['connect'];
}
