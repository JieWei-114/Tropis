import type { CacheKey } from '../../kernel/keyspace';
import type { HealthCheckable } from '../capability';

/**
 * Cache — derived data with a TTL that is safe to lose. Every write carries a
 * TTL (there is no TTL-less write), values are serialized by the port as
 * versioned JSON, and a read that fails to decode is a miss, never an error.
 * Use the kv capability for state that must survive until its TTL.
 */
export const CACHE = Symbol('CACHE');

export interface CachePort extends HealthCheckable {
  /** The cached value, or `undefined` on a miss. */
  get<T>(key: CacheKey): Promise<T | undefined>;
  /** Stores a JSON-serializable value (not `undefined`) for `ttlSeconds`. */
  set<T>(key: CacheKey, value: T, ttlSeconds: number): Promise<void>;
  del(key: CacheKey): Promise<void>;
  /**
   * Returns the cached value or runs `loader`, caching its result for
   * `ttlSeconds` plus up to 10 % jitter (so keys filled together do not
   * expire together). Concurrent misses for one key in this process share a
   * single loader call (single-flight). A loader rejection reaches every
   * waiter and is not cached. A failing store read or write degrades to
   * calling the loader, because cached data is by definition optional.
   *
   * A del() that lands while the loader runs wins: the miss takes a lease
   * on the key, del() removes it, and the loaded value is written only
   * while the lease is still there. So a load that read the old record
   * before an update cannot write it back after the update's del().
   */
  getOrLoad<T>(
    key: CacheKey,
    ttlSeconds: number,
    loader: () => Promise<T>,
  ): Promise<T>;
}

/**
 * Adapter-facing contract: raw strings with a TTL. Serialization and
 * single-flight live once in CacheClient, so adapters stay trivial and
 * cannot diverge on those rules.
 */
export interface CacheDriver extends HealthCheckable {
  getRaw(key: string): Promise<string | null>;
  setRaw(key: string, value: string, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<void>;
  /**
   * Takes a fill lease on a missing key: stores `lease` for `ttlSeconds`
   * only when the key is absent. False when the key exists (a value, or
   * another loader's lease).
   */
  lease(key: string, lease: string, ttlSeconds: number): Promise<boolean>;
  /**
   * Stores `value` only while the key still holds `lease`; false when a
   * del() or another write replaced it (the value is then dropped).
   */
  setRawIfLeased(
    key: string,
    lease: string,
    value: string,
    ttlSeconds: number,
  ): Promise<boolean>;
}

export const CACHE_ADAPTERS = ['redis', 'disabled'] as const;
export type CacheAdapterName = (typeof CACHE_ADAPTERS)[number];
