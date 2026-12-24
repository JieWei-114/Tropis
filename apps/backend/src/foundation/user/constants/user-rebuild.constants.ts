import { defineKey } from '../../../kernel/keyspace';
import type { JobQueueDefinition } from '../../../infrastructure/jobs/jobs.registry';

export const QUEUE_PROJECTION_REBUILD = 'projection-rebuild';
export const REBUILD_PAGE_JOB = 'rebuild-page';

/** Users one job rewrites; the job then queues the next page. */
export const REBUILD_PAGE_SIZE = 200;

/** Users rewritten at once, so live traffic keeps most of the store. */
export const REBUILD_CONCURRENCY = 5;

/** Writes of one user before the page is failed: they change all the time. */
export const REBUILD_WRITES_MAX = 5;

/**
 * Held while a page is written: forTenant(tenant, projection). Two rebuilds of
 * one tenant, or a timed-out attempt that is still running, take turns.
 */
export const REBUILD_LEASE = defineKey({
  capability: 'lock',
  module: 'user',
  name: 'rebuild',
  version: 'v1',
});

/** Outlives the job's timeout, so a lease never ends under a running page. */
export const REBUILD_LEASE_TTL_MS = 150_000;

/** One page at a time per worker; a failed page is retried, not the run. */
export const PROJECTION_REBUILD_QUEUE: JobQueueDefinition = {
  name: QUEUE_PROJECTION_REBUILD,
  processing: { concurrency: 1, lockDurationMs: 180_000, timeoutMs: 120_000 },
  defaults: {
    attempts: 5,
    backoff: { type: 'exponential', delayMs: 5_000 },
    removeOnComplete: 100,
    removeOnFail: 100,
  },
  deadLetter: true,
};
