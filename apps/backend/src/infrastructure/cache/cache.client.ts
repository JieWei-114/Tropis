import type { CacheKey } from '../../kernel/keyspace';
import { counter } from '../../kernel/observability/metrics';
import { createLogger } from '../../kernel/observability/logger';
import {
  assertPositiveInteger,
  CapabilityDisabledError,
  type CapabilityHealth,
} from '../capability';
import { randomUUID } from 'crypto';
import type { CachePort, CacheDriver } from './cache.port';
import {
  decodeCacheValue,
  encodeCacheLease,
  encodeCacheValue,
} from './cache.codec';

/** How long a fill lease lives: longer than a loader runs, short if one dies. */
export const CACHE_LEASE_TTL_SECONDS = 15;

/** Extra TTL share added at random to values getOrLoad writes. */
export const CACHE_TTL_JITTER = 0.1;

/** `ttlSeconds` plus up to CACHE_TTL_JITTER of it, as whole seconds. */
export function jitteredTtl(ttlSeconds: number, random = Math.random): number {
  return ttlSeconds + Math.floor(ttlSeconds * CACHE_TTL_JITTER * random());
}

export const CACHE_READS_METRIC = 'tropis_cache_reads_total';

/** Reads the store answered; a failed one is a capability call that failed. */
const reads = () =>
  counter(
    CACHE_READS_METRIC,
    'Cache reads, by key family and whether the value was there',
    ['cache', 'result'] as const,
  );

/** `<module>.<name>` of a key: `<app>:<env>:<scope>:cache:<module>:<name>:…`. */
const familyOf = (key: CacheKey): string =>
  key.split(':').slice(4, 6).join('.');

/** CachePort over any CacheDriver: codec, TTL checks and single-flight. */
export class CacheClient implements CachePort {
  private readonly logger = createLogger('cache');
  private readonly inflight = new Map<string, Promise<unknown>>();

  constructor(private readonly driver: CacheDriver) {}

  async get<T>(key: CacheKey): Promise<T | undefined> {
    const value = decodeCacheValue<T>(await this.driver.getRaw(key));
    reads().inc({
      cache: familyOf(key),
      result: value === undefined ? 'miss' : 'hit',
    });
    return value;
  }

  async set<T>(key: CacheKey, value: T, ttlSeconds: number): Promise<void> {
    assertPositiveInteger(ttlSeconds, 'Cache ttlSeconds');
    await this.driver.setRaw(key, encodeCacheValue(value), ttlSeconds);
  }

  async del(key: CacheKey): Promise<void> {
    try {
      await this.driver.del(key);
    } finally {
      // A load under way read the value from before; whoever asks from now on
      // gets a new one.
      this.inflight.delete(key);
    }
  }

  getOrLoad<T>(
    key: CacheKey,
    ttlSeconds: number,
    loader: () => Promise<T>,
  ): Promise<T> {
    try {
      assertPositiveInteger(ttlSeconds, 'Cache ttlSeconds');
    } catch (err) {
      return Promise.reject(err as Error);
    }
    const pending = this.inflight.get(key);
    if (pending) return pending as Promise<T>;

    const flight = this.load(key, ttlSeconds, loader).finally(() => {
      if (this.inflight.get(key) === flight) this.inflight.delete(key);
    });
    this.inflight.set(key, flight);
    return flight;
  }

  health(): Promise<CapabilityHealth> {
    return this.driver.health();
  }

  private async load<T>(
    key: CacheKey,
    ttlSeconds: number,
    loader: () => Promise<T>,
  ): Promise<T> {
    const token = randomUUID();
    let leased = false;
    try {
      const cached = await this.get<T>(key);
      if (cached !== undefined) return cached;
      leased = await this.driver.lease(
        key,
        encodeCacheLease(token),
        CACHE_LEASE_TTL_SECONDS,
      );
    } catch (err) {
      if (err instanceof CapabilityDisabledError) throw err;
      this.logger.warn(
        'read-failed',
        'Cache read failed, loading directly',
        {},
        err,
      );
    }

    const value = await loader();
    // Without the lease (another process is filling the key, or the store
    // failed) the value is served but not written: only the lease holder
    // writes, and only if no del() came in between.
    if (value !== undefined && leased) {
      await this.driver
        .setRawIfLeased(
          key,
          encodeCacheLease(token),
          encodeCacheValue(value),
          jitteredTtl(ttlSeconds),
        )
        .catch((err: unknown) => {
          this.logger.warn('write-failed', 'Cache write failed', {}, err);
        });
    }
    return value;
  }
}
