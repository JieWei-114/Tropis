import type { OnApplicationShutdown } from '@nestjs/common';
import type { TenantId } from '../../../../kernel/keyspace';
import { probeCapability, type CapabilityHealth } from '../../../capability';
import type { Job, JobsOptions } from 'bullmq';
import type {
  DeadJob,
  EnqueueOptions,
  EnqueuedJob,
  JobCounts,
  JobsPort,
  RedrivenJob,
} from '../../jobs.port';
import { failReason } from '../../fail-reason';
import { tenantOfJob } from '../../job-tenant';
import { enqueueWithTrace } from '../../job-trace';
import { QUEUE_DLQ, type JobQueueRegistry } from '../../jobs.registry';
import { toJobsOptions } from './bullmq-options';
import type { BullmqQueues } from './bullmq-queues';

/** `messaging.system` of job spans. */
export const BULLMQ_SYSTEM = 'bullmq';

/** What the worker adds to a job's data when it dead-letters it (bullmq-workers.service.ts). */
interface DeadLetterData extends Record<string, unknown> {
  __sourceQueue?: string;
  __sourceJobId?: string;
  __sourceOpts?: Pick<JobsOptions, 'attempts' | 'backoff'>;
  __failReason?: unknown;
  __attemptsMade?: number;
}

function withoutMarkers(data: DeadLetterData): Record<string, unknown> {
  const original: Record<string, unknown> = { ...data };
  for (const key of [
    '__sourceQueue',
    '__sourceJobId',
    '__sourceOpts',
    '__failReason',
    '__attemptsMade',
  ]) {
    delete original[key];
  }
  return original;
}

/** JobsPort over BullMQ, for the queues in the registry. */
export class BullmqJobsAdapter implements JobsPort, OnApplicationShutdown {
  constructor(
    private readonly registry: JobQueueRegistry,
    private readonly queues: BullmqQueues,
  ) {}

  async enqueue<T>(
    tenantId: TenantId | null,
    queue: string,
    name: string,
    data: T,
    options: EnqueueOptions = {},
  ): Promise<EnqueuedJob> {
    const definition = this.registry.get(queue);
    const target = this.queues.get(queue);
    return enqueueWithTrace(
      BULLMQ_SYSTEM,
      tenantId,
      queue,
      name,
      data,
      async (traced) => {
        const job = await target.add(
          name,
          traced,
          toJobsOptions({ ...definition.defaults, ...options }),
        );
        return { id: job.id };
      },
    );
  }

  async counts(queue: string): Promise<JobCounts> {
    this.registry.get(queue);
    const q = this.queues.get(queue);
    const [waiting, active, completed, failed] = await Promise.all([
      q.getWaitingCount(),
      q.getActiveCount(),
      q.getCompletedCount(),
      q.getFailedCount(),
    ]);
    return { waiting, active, completed, failed };
  }

  async deadJobs(limit: number): Promise<DeadJob[]> {
    const jobs = (await this.queues
      .get(QUEUE_DLQ)
      .getJobs(
        ['completed', 'waiting', 'active', 'failed', 'delayed'],
        0,
        limit - 1,
        true,
      )) as Job<DeadLetterData>[];
    // BullMQ answers with up to `limit` jobs of each state, one state after the
    // other. A job can expire between the listing and the read of its data.
    const oldest = jobs
      .filter(Boolean)
      .sort((a, b) => a.timestamp - b.timestamp)
      .slice(0, limit);
    return oldest.map((job) => ({
      id: String(job.id),
      queue: job.data.__sourceQueue ?? '',
      name: job.name,
      failReason: failReason(job.data.__failReason).split('\n')[0],
      failedAt: new Date(job.timestamp),
      tenantId: tenantOfJob(job.data),
      attempts: job.data.__attemptsMade ?? 0,
    }));
  }

  async redriveDeadJob(id: string): Promise<RedrivenJob | null> {
    const dead = (await this.queues.get(QUEUE_DLQ).getJob(id)) as
      | Job<DeadLetterData>
      | undefined;
    const source = dead?.data.__sourceQueue;
    if (!dead || !source) return null;
    const queue = this.queues.get(source);
    const { __sourceJobId, __sourceOpts } = dead.data;
    const failed = __sourceJobId ? await queue.getJob(__sourceJobId) : null;
    let redriven: RedrivenJob;
    if (failed && (await failed.isFailed())) {
      await failed.retry('failed', {
        resetAttemptsMade: true,
        resetAttemptsStarted: true,
      });
      redriven = { queue: source, id: failed.id };
    } else {
      // BullMQ no longer holds it: a new job with what the first one was given.
      // The queue's defaults too: they say how long a finished job is kept.
      const job = await queue.add(dead.name, withoutMarkers(dead.data), {
        ...toJobsOptions(this.registry.get(source).defaults ?? {}),
        ...__sourceOpts,
      });
      redriven = { queue: source, id: job.id };
    }
    await dead.remove();
    return redriven;
  }

  health(): Promise<CapabilityHealth> {
    return probeCapability('bullmq', async () => {
      // One small read: BullMQ's client type has no ping.
      await this.queues.get(QUEUE_DLQ).isPaused();
    });
  }

  onApplicationShutdown(): Promise<void> {
    return this.queues.close();
  }
}
