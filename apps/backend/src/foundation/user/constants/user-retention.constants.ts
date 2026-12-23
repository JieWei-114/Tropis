import type { JobQueueDefinition } from '../../../infrastructure/jobs/jobs.registry';

export const QUEUE_USER_MAINTENANCE = 'user-maintenance';
export const ANONYMIZE_DELETED_USERS_JOB = 'anonymize-deleted-users';

/** Users anonymized per query; the job loops until a tenant has none left. */
export const ANONYMIZE_BATCH = 200;

/**
 * Daily, from the scheduler. A failed run is retried, then dead-lettered so
 * it is seen; tomorrow's run picks up whatever it left. One at a time, and
 * up to 9 minutes a run: a large backlog is worked through, not raced.
 */
export const USER_MAINTENANCE_QUEUE: JobQueueDefinition = {
  name: QUEUE_USER_MAINTENANCE,
  processing: { concurrency: 1, lockDurationMs: 600_000, timeoutMs: 540_000 },
  defaults: {
    attempts: 3,
    backoff: { type: 'exponential', delayMs: 60_000 },
    removeOnComplete: 30,
    removeOnFail: 30,
  },
  deadLetter: true,
};
