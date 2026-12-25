import type { TenantId } from '../../kernel/keyspace';
import type { HealthCheckable } from '../capability';

/**
 * Jobs — background work on named queues with retries. Producers enqueue
 * through JOBS; consumers are providers marked @JobHandler(queue) that the
 * adapter runs. A job whose retries are exhausted moves to the dead-letter
 * queue when its queue is registered with `deadLetter: true`. Every job
 * carries the tenant it was enqueued for, or that it belongs to none, and runs
 * in that scope (job-tenant.ts).
 */
export const JOBS = Symbol('JOBS');

export interface JobBackoff {
  type: 'fixed' | 'exponential';
  delayMs: number;
}

export interface EnqueueOptions {
  /** Deduplicates: a second enqueue with the same id is dropped. */
  jobId?: string;
  delayMs?: number;
  attempts?: number;
  backoff?: JobBackoff;
  priority?: number;
  /** Completed jobs to keep (a count, or an age), or true/false for all/none. */
  removeOnComplete?: number | boolean | JobRetention;
  /** Failed jobs to keep (a count, or an age), or true/false for all/none. */
  removeOnFail?: number | boolean | JobRetention;
}

/** Keep jobs for `ageSeconds` (and at most `count` of them, when set). */
export interface JobRetention {
  ageSeconds: number;
  count?: number;
}

export interface EnqueuedJob {
  id: string | undefined;
}

export interface JobCounts {
  waiting: number;
  active: number;
  completed: number;
  failed: number;
}

/** A job that spent its attempts and waits for an operator. */
export interface DeadJob {
  id: string;
  /** The queue it failed on. */
  queue: string;
  name: string;
  failReason: string;
  failedAt: Date;
  /** The tenant it was enqueued for; null when it belongs to none. */
  tenantId: string | null;
  /** Attempts it spent; 0 when that was not recorded. */
  attempts: number;
}

/** The job a dead one runs as again. */
export interface RedrivenJob {
  queue: string;
  id: string | undefined;
}

export interface JobsPort extends HealthCheckable {
  /**
   * Adds a job for `tenantId`; null for one that belongs to no tenant
   * (maintenance across them), which runs in the global scope. The queue's
   * registered defaults apply under `options`.
   */
  enqueue<T>(
    tenantId: TenantId | null,
    queue: string,
    name: string,
    data: T,
    options?: EnqueueOptions,
  ): Promise<EnqueuedJob>;
  counts(queue: string): Promise<JobCounts>;
  /** Dead-lettered jobs of every queue, oldest first. */
  deadJobs(limit: number): Promise<DeadJob[]>;
  /**
   * Runs a dead-lettered job again with a fresh attempt budget and drops it
   * from the dead letters; null when there is none with this id.
   */
  redriveDeadJob(id: string): Promise<RedrivenJob | null>;
}

/**
 * The process shuts down before the attempt is over. It counts for nothing: the
 * job goes back to its queue, so a handler that throws it on must not record a
 * failure.
 */
export class JobInterruptedError extends Error {
  constructor() {
    super('The process shuts down; the job runs again in another');
    this.name = 'JobInterruptedError';
  }
}

/** What a handler receives for one attempt of a job. */
export interface JobContext<T = unknown> {
  id: string | undefined;
  name: string;
  data: T;
  /** The tenant the job was enqueued for; null when it belongs to none. */
  tenantId: TenantId | null;
  /** Attempts already made before this one. */
  attemptsMade: number;
  /**
   * Aborted when the attempt exceeds its queue's timeout (the attempt has
   * then already failed), and with a JobInterruptedError when the process
   * shuts down; long handlers pass it to their I/O and stop.
   */
  signal?: AbortSignal;
}

/** Implemented by @JobHandler providers; a rejection counts as a failed attempt. */
export interface JobProcessor<T = unknown> {
  process(job: JobContext<T>): Promise<void>;
}
