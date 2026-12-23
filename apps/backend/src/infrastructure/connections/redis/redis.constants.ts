/**
 * The two Redis connections (D-23). Business code never injects them: it
 * depends on the capability ports instead.
 *
 * - REDIS_CLIENT, the state connection (REDIS_STATE_*): kv (token
 *   revocations, refresh sessions), lock, dedup claims, rate-limit counters
 *   and the BullMQ queues. Losing a key there changes behaviour: a revoked
 *   token works again, a lockout resets, a job disappears. So it must not
 *   evict (noeviction) and, in production, must persist (AOF) on its own
 *   instance with a replica.
 * - REDIS_CACHE_CLIENT, the cache connection (REDIS_CACHE_*): the read
 *   cache and the realtime pub/sub, which only hold what can be rebuilt or
 *   is gone the moment it is delivered. It may evict (allkeys-lru) and need
 *   not persist.
 *
 * Unset, both use REDIS_HOST / REDIS_PORT / REDIS_PASSWORD, so a dev or
 * staging environment can point both at one instance.
 */
export const REDIS_CLIENT = Symbol('REDIS_STATE_CLIENT');
export const REDIS_CACHE_CLIENT = Symbol('REDIS_CACHE_CLIENT');
