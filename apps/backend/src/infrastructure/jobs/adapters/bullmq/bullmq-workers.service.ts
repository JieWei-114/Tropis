import {
  Inject,
  Injectable,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DiscoveryService, Reflector } from '@nestjs/core';
import {
  DelayedError,
  UnrecoverableError,
  WaitingError,
  Worker,
  type Job,
} from 'bullmq';
import { classifyFailure } from '../../../capability';
import { createLogger } from '../../../../kernel/observability/logger';
import { JOB_HANDLER_METADATA } from '../../job-handler.decorator';
import { jobMetrics } from '../../job-metrics';
import { processWithTrace } from '../../job-trace';
import { JobInterruptedError, type JobProcessor } from '../../jobs.port';
import {
  DEAD_LETTER_RETENTION,
  JOB_QUEUES,
  QUEUE_DLQ,
  processingOf,
  type JobProcessing,
  type JobQueueRegistry,
} from '../../jobs.registry';
import { BULLMQ_SYSTEM } from './bullmq-jobs.adapter';
import {
  bullmqConnection,
  bullmqPrefix,
  LEGACY_BULLMQ_PREFIX,
  keepJobs,
} from './bullmq-options';
import { BullmqQueues } from './bullmq-queues';

/** Job states that still hold work a worker would run. */
const UNFINISHED_STATES = [
  'waiting',
  'active',
  'delayed',
  'prioritized',
  'paused',
  'waiting-children',
] as const;

/** How often the queues are counted (tropis_jobs_queue_jobs). */
export const QUEUE_COUNT_INTERVAL_MS = 15_000;

/** The wait before a job is tried again while its dependency is down: doubles. */
export const OUTAGE_RETRY_BASE_MS = 5_000;
export const OUTAGE_RETRY_MAX_MS = 5 * 60_000;

/**
 * How long after it fell due a job may wait out an outage. Past it, failures
 * spend attempts again, so a dependency that is gone for good (a host name that
 * no longer resolves) ends in the dead-letter queue and is seen.
 */
export const OUTAGE_MAX_MS = 24 * 3600_000;

/**
 * How long a shutdown lets running jobs finish before it interrupts them: the
 * attempt limit of an ordinary job (DEFAULT_JOB_PROCESSING). An interrupted one
 * gets JOB_STOP_MS to stop. Both sit inside the worker role's 55 s shutdown
 * deadline (bootstrap.ts shutdownDeadlineMs): a job the process dies with is
 * found only when its lock expires, and the second time is dead-lettered.
 */
export const JOB_SHUTDOWN_GRACE_MS = 30_000;
export const JOB_STOP_MS = 10_000;

/** An attempt that outlived its queue's timeoutMs. */
export class JobTimeoutError extends Error {
  constructor(queue: string, timeoutMs: number) {
    super(`Job of ${queue} exceeded its ${timeoutMs} ms timeout`);
    this.name = 'JobTimeoutError';
  }
}

/**
 * Runs one attempt, failing it after `timeoutMs` and aborting the handler's
 * signal. `stop` aborts that signal too, and fails the attempt when the handler
 * has not ended JOB_STOP_MS later.
 */
export async function withJobTimeout<T>(
  queue: string,
  timeoutMs: number,
  run: (signal: AbortSignal) => Promise<T>,
  stop: AbortSignal = new AbortController().signal,
): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let stopTimer: NodeJS.Timeout | undefined;
  let onStop!: () => void;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new JobTimeoutError(queue, timeoutMs);
      controller.abort(err);
      reject(err);
    }, timeoutMs);
    onStop = () => {
      controller.abort(stop.reason);
      stopTimer = setTimeout(() => reject(stop.reason as Error), JOB_STOP_MS);
    };
  });
  if (stop.aborted) onStop();
  else stop.addEventListener('abort', onStop, { once: true });
  try {
    return await Promise.race([run(controller.signal), timeout]);
  } finally {
    stop.removeEventListener('abort', onStop);
    clearTimeout(timer);
    clearTimeout(stopTimer);
  }
}

/**
 * Runs every @JobHandler provider as a BullMQ worker on its queue, with
 * the queue's concurrency, lock duration and per-attempt timeout
 * (JobQueueDefinition.processing).
 *
 * Queues live under `<app>:<env>:jobs` (bullmqPrefix). A queue that still
 * holds unfinished jobs under BullMQ's default `bull` prefix, from before
 * queues were namespaced, also gets a worker there until those are done.
 *
 * A failure is handled by its class (capability/failure-class.ts). While a
 * dependency is unreachable the job waits, without spending an attempt, for up
 * to OUTAGE_MAX_MS; only that job waits, since the next one in the queue may
 * need something else. A job that a shutdown interrupts goes back to its queue,
 * without spending one either. A permanent failure (the input is wrong) is not
 * retried. When a job of a `deadLetter` queue fails its last attempt, or fails
 * permanently, it is copied to QUEUE_DLQ with `__sourceQueue`, `__sourceJobId`, `__sourceOpts`,
 * `__failReason` and `__attemptsMade`, where DeadLetterJob logs it and an operator replays it with
 * the devtools `jobs-dlq` tool.
 */
@Injectable()
export class BullmqWorkersService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = createLogger('jobs');
  private readonly workers: Worker[] = [];
  /** Queues this process has a handler for. */
  private readonly handled = new Set<string>();
  private counting?: NodeJS.Timeout;
  /** Aborts when a shutdown waits no longer for running jobs. */
  private readonly interrupt = new AbortController();
  /** Copies to the dead-letter queue still being written. */
  private readonly deadLetters = new Set<Promise<void>>();
  private readonly queues: BullmqQueues;
  private readonly prefix = bullmqPrefix();

  constructor(
    private readonly discovery: DiscoveryService,
    private readonly reflector: Reflector,
    private readonly config: ConfigService,
    @Inject(JOB_QUEUES) private readonly registry: JobQueueRegistry,
  ) {
    this.queues = new BullmqQueues(bullmqConnection(config));
  }

  onApplicationBootstrap(): void {
    for (const wrapper of this.discovery.getProviders()) {
      const instance = wrapper.instance as unknown;
      const metatype = wrapper.metatype;
      if (!instance || !metatype) continue;
      const queue = this.reflector.get<string | undefined>(
        JOB_HANDLER_METADATA,
        metatype,
      );
      if (!queue) continue;
      this.start(queue, instance as JobProcessor);
      this.handled.add(queue);
    }
    void this.countQueues();
    this.counting = setInterval(
      () => void this.countQueues(),
      QUEUE_COUNT_INTERVAL_MS,
    );
    this.counting.unref();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.counting);
    const grace = setTimeout(
      () => this.interrupt.abort(new JobInterruptedError()),
      JOB_SHUTDOWN_GRACE_MS,
    );
    await Promise.all(
      this.workers.map((w) => w.close().catch(() => undefined)),
    );
    clearTimeout(grace);
    this.workers.length = 0;
    // A closing worker does not wait for its event handlers, and the copies
    // need the queues.
    await Promise.all(this.deadLetters);
    await this.queues.close();
  }

  /** Not counted on scrape: a Redis that hangs would take all metrics with it. */
  private async countQueues(): Promise<void> {
    const { queued } = jobMetrics();
    await Promise.all(
      [...this.handled].map(async (queue) => {
        try {
          const counts = await this.queues
            .get(queue)
            .getJobCounts('waiting', 'prioritized', 'active', 'delayed');
          queued.set(
            { queue, state: 'waiting' },
            counts.waiting + counts.prioritized,
          );
          queued.set({ queue, state: 'active' }, counts.active);
          queued.set({ queue, state: 'delayed' }, counts.delayed);
        } catch (err) {
          // No number is better than an old one, which the autoscaler would follow.
          for (const state of ['waiting', 'active', 'delayed']) {
            queued.remove({ queue, state });
          }
          this.logger.warn(
            'queue-count-failed',
            'The jobs of a queue could not be counted',
            { 'messaging.destination.name': queue },
            err,
          );
        }
      }),
    );
  }

  private start(queue: string, handler: JobProcessor): void {
    const processing = processingOf(this.registry.get(queue));
    this.run(queue, handler, processing, this.prefix);
    void this.drainLegacy(queue, handler, processing);
  }

  /** Starts a worker on the legacy prefix when that queue still has jobs. */
  private async drainLegacy(
    queue: string,
    handler: JobProcessor,
    processing: JobProcessing,
  ): Promise<void> {
    if (this.prefix === LEGACY_BULLMQ_PREFIX) return;
    const legacy = new BullmqQueues(
      bullmqConnection(this.config),
      LEGACY_BULLMQ_PREFIX,
    );
    try {
      const counts = await legacy.get(queue).getJobCounts(...UNFINISHED_STATES);
      const left = Object.values(counts).reduce((a, b) => a + b, 0);
      if (left === 0) return;
      this.logger.info(
        'legacy-queue-draining',
        'Draining jobs left under the unprefixed queue',
        {
          'messaging.destination.name': queue,
          'job.legacy_prefix': LEGACY_BULLMQ_PREFIX,
          'job.count': left,
        },
      );
      this.run(queue, handler, processing, LEGACY_BULLMQ_PREFIX);
    } catch (err) {
      this.logger.warn(
        'legacy-queue-check-failed',
        'Could not check the unprefixed queue for leftover jobs',
        { 'messaging.destination.name': queue },
        err,
      );
    } finally {
      await legacy.close();
    }
  }

  private run(
    queue: string,
    handler: JobProcessor,
    processing: JobProcessing,
    prefix: string,
  ): void {
    const definition = this.registry.get(queue);
    const worker = new Worker(
      queue,
      (job: Job, token?: string) => {
        // Postponing and retrying change `job.delay`, never `opts.delay`.
        const due = job.timestamp + (job.opts.delay ?? 0);
        // A retry's wait is its backoff, not a queue nobody works on.
        if (job.attemptsStarted <= 1) {
          jobMetrics().waited.observe(
            { queue },
            Math.max(0, Date.now() - due) / 1000,
          );
        }
        const attempt = {
          id: job.id,
          name: job.name,
          data: job.data as unknown,
          attemptsMade: job.attemptsMade,
        };
        return processWithTrace(
          BULLMQ_SYSTEM,
          queue,
          attempt,
          (data, tenantId) =>
            withJobTimeout(
              queue,
              processing.timeoutMs,
              (signal) =>
                handler.process({ ...attempt, data, tenantId, signal }),
              this.interrupt.signal,
            ),
        ).catch(async (err: unknown) => {
          const kind = classifyFailure(err);
          // Retrying cannot fix a permanent failure: fail it now, and the
          // failed handler dead-letters it.
          if (kind === 'permanent') {
            throw new UnrecoverableError((err as Error).message);
          }
          if (this.interrupt.signal.aborted) {
            await job.moveToWait(token);
            this.logger.info(
              'job-interrupted',
              'Shutting down; the job goes back to its queue without spending an attempt',
              {
                'messaging.destination.name': queue,
                'messaging.message.id': job.id,
                'job.attempts_made': job.attemptsMade,
              },
            );
            // Tells BullMQ the job was moved, not failed.
            throw new WaitingError();
          }
          if (kind === 'infra' && Date.now() - due < OUTAGE_MAX_MS) {
            await this.postpone(queue, job, token, err);
            // Tells BullMQ the job was moved, not failed.
            throw new DelayedError();
          }
          throw err;
        });
      },
      {
        connection: bullmqConnection(this.config),
        prefix,
        concurrency: processing.concurrency,
        lockDuration: processing.lockDurationMs,
      },
    );
    worker.on('failed', (job, err) => {
      if (!job || !definition.deadLetter) return;
      const copy = this.deadLetter(queue, job, err).finally(() =>
        this.deadLetters.delete(copy),
      );
      this.deadLetters.add(copy);
    });
    worker.on('error', (err) =>
      this.logger.warn(
        'worker-error',
        'Job worker errored',
        { 'messaging.destination.name': queue },
        err,
      ),
    );
    this.workers.push(worker);
    this.logger.info('worker-started', 'Job handler started', {
      'messaging.destination.name': queue,
      'job.handler': handler.constructor.name,
      'job.prefix': prefix,
      'job.concurrency': processing.concurrency,
    });
  }

  /** Puts the job back to run later, its attempts untouched. */
  private async postpone(
    queue: string,
    job: Job,
    token: string | undefined,
    err: unknown,
  ): Promise<void> {
    const waits = Math.max(1, job.attemptsStarted - job.attemptsMade);
    const delayMs = Math.min(
      OUTAGE_RETRY_BASE_MS * 2 ** (waits - 1),
      OUTAGE_RETRY_MAX_MS,
    );
    await job.moveToDelayed(Date.now() + delayMs, token);
    jobMetrics().postponed.inc({ queue });
    this.logger.warn(
      'job-postponed',
      'A dependency is unreachable; the job waits without spending an attempt',
      {
        'messaging.destination.name': queue,
        'messaging.message.id': job.id,
        'job.attempts_made': job.attemptsMade,
        'job.waits': waits,
        'job.delay_ms': delayMs,
      },
      err,
    );
  }

  /** After all retries are exhausted, move the job to the DLQ. */
  private async deadLetter(queue: string, job: Job, err: Error): Promise<void> {
    const attemptsLeft = (job.opts.attempts ?? 1) - (job.attemptsMade ?? 0);
    if (attemptsLeft > 0 && err?.name !== 'UnrecoverableError') return;
    const dlq = this.queues.get(QUEUE_DLQ);
    try {
      await dlq.add(
        job.name,
        {
          ...(job.data as Record<string, unknown>),
          __sourceQueue: queue,
          __sourceJobId: job.id,
          __sourceOpts: {
            attempts: job.opts.attempts,
            backoff: job.opts.backoff,
          },
          __failReason: err.message,
          __attemptsMade: job.attemptsMade,
        },
        {
          removeOnComplete: keepJobs(DEAD_LETTER_RETENTION),
          removeOnFail: keepJobs(DEAD_LETTER_RETENTION),
        },
      );
      jobMetrics().deadLettered.inc({ queue });
      this.logger.warn(
        'job-dead-lettered',
        'Job moved to the dead-letter queue after its last attempt',
        {
          'messaging.destination.name': queue,
          'messaging.message.id': job.id,
          'job.attempts_made': job.attemptsMade,
        },
        err,
      );
    } catch (dlqErr) {
      this.logger.error(
        'dead-letter-failed',
        'Job could not be moved to the dead-letter queue',
        dlqErr,
        {
          'messaging.destination.name': queue,
          'messaging.message.id': job.id,
        },
      );
    }
  }
}
