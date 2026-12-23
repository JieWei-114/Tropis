import type { EnqueueOptions, JobRetention } from './jobs.port';

/**
 * How a queue's worker runs its jobs. `timeoutMs` fails an attempt that
 * runs longer (it is retried like any failure, and the handler's signal is
 * aborted); `lockDurationMs` is how long a worker owns a job between lock
 * renewals and must exceed the timeout, or a job still running could be
 * judged stalled and handed to a second worker.
 */
export interface JobProcessing {
  /** Jobs of this queue one process runs at once. */
  concurrency: number;
  lockDurationMs: number;
  timeoutMs: number;
}

/** For a queue that declares none: one job at a time, 30 s per attempt. */
export const DEFAULT_JOB_PROCESSING: JobProcessing = {
  concurrency: 1,
  lockDurationMs: 60_000,
  timeoutMs: 30_000,
};

/** A queue, declared by the module that owns it (JobsModule.forFeature). */
export interface JobQueueDefinition {
  name: string;
  /** Applied under the caller's EnqueueOptions on every enqueue. */
  defaults: EnqueueOptions;
  /** Move a job to QUEUE_DLQ once its retries are exhausted. */
  deadLetter: boolean;
  /** DEFAULT_JOB_PROCESSING when omitted. */
  processing?: JobProcessing;
}

/** The queue's processing settings; throws when the lock would not outlast the timeout. */
export function processingOf(definition: JobQueueDefinition): JobProcessing {
  const processing = definition.processing ?? DEFAULT_JOB_PROCESSING;
  if (
    !Number.isInteger(processing.concurrency) ||
    processing.concurrency < 1 ||
    processing.timeoutMs >= processing.lockDurationMs
  ) {
    throw new Error(
      `Job queue ${JSON.stringify(definition.name)}: concurrency must be a positive integer and timeoutMs below lockDurationMs`,
    );
  }
  return processing;
}

/** Jobs that exhausted their retries on a `deadLetter` queue, owned by the capability. */
export const QUEUE_DLQ = 'dead-letter';

/**
 * How long a dead-lettered job is kept for an operator to look at and
 * replay (devtools `jobs-dlq`). Bounded: a job holds whatever its producer
 * put in it, so keeping them forever keeps that data forever.
 */
export const DEAD_LETTER_RETENTION: JobRetention = {
  ageSeconds: 14 * 24 * 3600,
};

export const DEAD_LETTER_QUEUE: JobQueueDefinition = {
  name: QUEUE_DLQ,
  defaults: {
    removeOnComplete: DEAD_LETTER_RETENTION,
    removeOnFail: DEAD_LETTER_RETENTION,
  },
  deadLetter: false,
  processing: DEFAULT_JOB_PROCESSING,
};

/** The JobQueueRegistry of the process. */
export const JOB_QUEUES = Symbol('JOB_QUEUES');

export class UnknownJobQueueError extends Error {
  constructor(queue: string) {
    super(
      `Unknown job queue ${JSON.stringify(queue)}; register it with JobsModule.forFeature`,
    );
    this.name = 'UnknownJobQueueError';
  }
}

/**
 * The queues this process serves: the dead-letter queue plus every queue a
 * module imported with JobsModule.forFeature. A queue exists in a role only
 * when a module of that role declares it.
 */
export class JobQueueRegistry {
  private readonly queues = new Map<string, JobQueueDefinition>([
    [QUEUE_DLQ, DEAD_LETTER_QUEUE],
  ]);

  register(definition: JobQueueDefinition): void {
    processingOf(definition);
    const existing = this.queues.get(definition.name);
    if (existing && existing !== definition) {
      throw new Error(
        `Job queue ${JSON.stringify(definition.name)} is declared twice`,
      );
    }
    this.queues.set(definition.name, definition);
  }

  get(name: string): JobQueueDefinition {
    const definition = this.queues.get(name);
    if (!definition) throw new UnknownJobQueueError(name);
    return definition;
  }

  names(): string[] {
    return [...this.queues.keys()];
  }
}
