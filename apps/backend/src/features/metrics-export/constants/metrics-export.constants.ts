import type { JobQueueDefinition } from '../../../infrastructure/jobs/jobs.registry';

export const METRICS_EXPORT_QUEUE_NAME = 'metrics-export';
export const JOB_MAKE_EXPORT = 'make-export';
export const JOB_DELETE_FILE = 'delete-file';

/** Tries to make one export before it is `failed`. */
export const EXPORT_ATTEMPTS = 3;
/** How long one waits for a lake that cannot be reached, then the same. */
export const EXPORT_WAIT_MAX_MS = 3600_000;

/** One query on the lake at a time per worker: it is the slowest thing here. */
export const METRICS_EXPORT_QUEUE: JobQueueDefinition = {
  name: METRICS_EXPORT_QUEUE_NAME,
  // Longer than Trino lets a query run (trino-warehouse.adapter.ts).
  processing: { concurrency: 1, lockDurationMs: 420_000, timeoutMs: 360_000 },
  defaults: {
    attempts: EXPORT_ATTEMPTS,
    backoff: { type: 'exponential', delayMs: 10_000 },
    removeOnComplete: 100,
    removeOnFail: 100,
  },
  // A file nobody deleted; an export that failed says so itself.
  deadLetter: true,
};

export const EXPORT_MAX_DAYS = 366;
/** Held in memory while the file is written; far above a year of any metric. */
export const EXPORT_MAX_ROWS = 100_000;

/** The export and its file are kept this long. */
export const EXPORT_RETENTION_MS = 7 * 24 * 3600_000;
/** A download link lives this long; reading the export again makes a new one. */
export const EXPORT_LINK_TTL_S = 15 * 60;

export const EXPORT_METRICS = [
  'daily_active_users',
  'signup_funnel',
  'retention_cohorts',
  'events_per_tenant',
] as const;
export type ExportMetric = (typeof EXPORT_METRICS)[number];

/** The gold model behind each metric (data/dbt/models/gold), in `lake`. */
export const METRIC_TABLES: Record<
  ExportMetric,
  { dayColumn: string; columns: readonly string[] }
> = {
  daily_active_users: {
    dayColumn: 'day',
    columns: ['day', 'signed_in_people', 'devices', 'sessions'],
  },
  signup_funnel: {
    dayColumn: 'day',
    columns: ['day', 'visited', 'registered', 'signed_in'],
  },
  retention_cohorts: {
    dayColumn: 'cohort_week',
    columns: ['cohort_week', 'weeks_later', 'cohort_people', 'active_people'],
  },
  events_per_tenant: {
    dayColumn: 'day',
    columns: ['day', 'event', 'events'],
  },
};
