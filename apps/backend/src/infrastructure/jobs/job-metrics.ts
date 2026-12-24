import { counter, gauge, histogram } from '../../kernel/observability/metrics';

export const JOBS_COMPLETED_METRIC = 'tropis_jobs_completed_total';
export const JOBS_FAILED_METRIC = 'tropis_jobs_failed_total';
export const JOBS_POSTPONED_METRIC = 'tropis_jobs_postponed_total';
export const JOBS_DEAD_LETTERED_METRIC = 'tropis_jobs_dead_lettered_total';
export const JOBS_QUEUE_METRIC = 'tropis_jobs_queue_jobs';
export const JOBS_WAIT_METRIC = 'tropis_jobs_wait_seconds';

/** From taken at once to left for an hour. */
const WAIT_BUCKETS = [0.01, 0.05, 0.25, 1, 5, 15, 60, 300, 900, 3600];

/**
 * Job throughput per queue (queue names are code constants). `failed`
 * counts attempts, so a job retried three times counts three.
 */
export function jobMetrics() {
  return {
    completed: counter(JOBS_COMPLETED_METRIC, 'Job attempts that completed', [
      'queue',
    ] as const),
    failed: counter(JOBS_FAILED_METRIC, 'Job attempts that failed', [
      'queue',
    ] as const),
    postponed: counter(
      JOBS_POSTPONED_METRIC,
      'Job attempts put back because a dependency was unreachable',
      ['queue'] as const,
    ),
    deadLettered: counter(
      JOBS_DEAD_LETTERED_METRIC,
      'Jobs moved to the dead-letter queue after their last attempt',
      ['queue'] as const,
    ),
    /** Every worker process reports the same queues: take the maximum. */
    queued: gauge(
      JOBS_QUEUE_METRIC,
      'Jobs in a queue now, by state (waiting, active, delayed)',
      ['queue', 'state'] as const,
    ),
    waited: histogram(
      JOBS_WAIT_METRIC,
      'Time a due job waited until a worker took it, in seconds',
      ['queue'] as const,
      undefined,
      WAIT_BUCKETS,
    ),
  };
}
