import { EventEmitter } from 'events';
import type { Pool, PoolClient } from 'pg';
import { register } from 'prom-client';
import {
  measureMongoPool,
  measurePostgresPool,
  POOL_WAIT_METRIC,
} from '../pool-metrics';

/** How many waits were counted, e.g. `{ 'postgres ok': 2 }`. */
async function waits() {
  const metric = await register.getSingleMetric(POOL_WAIT_METRIC)!.get();
  const counts = (
    metric.values as {
      metricName?: string;
      labels: Record<string, string>;
      value: number;
    }[]
  ).filter(({ metricName }) => metricName === `${POOL_WAIT_METRIC}_count`);
  return Object.fromEntries(
    counts.map(({ labels, value }) => [
      `${labels.pool} ${labels.outcome}`,
      value,
    ]),
  );
}

describe('the wait for a pool connection', () => {
  beforeEach(() => register.resetMetrics());

  it('is counted for MongoDB, failures apart', async () => {
    const client = new EventEmitter();
    measureMongoPool(client as never);

    client.emit('connectionCheckedOut', { durationMS: 2 });
    client.emit('connectionCheckOutFailed', { durationMS: 5000 });

    await expect(waits()).resolves.toMatchObject({
      'mongodb ok': 1,
      'mongodb failed': 1,
    });
  });

  // `pool.query` takes its connection with a callback, the rest awaits it.
  it('is counted for both ways PostgreSQL gives a connection', async () => {
    const client = { query: jest.fn() } as unknown as PoolClient;
    let full = false;
    const connect = (callback?: (...args: unknown[]) => void) => {
      const err = full ? new Error('timeout') : undefined;
      if (callback) return callback(err, client, jest.fn());
      return err ? Promise.reject(err) : Promise.resolve(client);
    };
    const pool = { connect } as unknown as Pool;
    measurePostgresPool(pool);

    await expect(pool.connect()).resolves.toBe(client);
    const callback = jest.fn();
    pool.connect(callback);
    expect(callback.mock.calls[0]).toContain(client);
    full = true;
    await expect(pool.connect()).rejects.toThrow('timeout');

    await expect(waits()).resolves.toMatchObject({
      'postgres ok': 2,
      'postgres failed': 1,
    });
  });
});
