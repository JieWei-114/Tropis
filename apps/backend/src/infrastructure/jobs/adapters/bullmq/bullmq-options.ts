import type { ConfigService } from '@nestjs/config';
import type { ConnectionOptions, JobsOptions } from 'bullmq';
import { resolveKeyspaceSettings } from '../../../../kernel/keyspace';
import type { EnqueueOptions, JobRetention } from '../../jobs.port';

/**
 * BullMQ's own key prefix, used before queues were namespaced. Workers keep
 * draining a queue's jobs under it (BullmqWorkersService) until none is left.
 */
export const LEGACY_BULLMQ_PREFIX = 'bull';

/**
 * Key prefix of every queue: `<KEYSPACE_APP>:<KEYSPACE_ENV>:jobs`, the same
 * app/env pair as the keyspace, so two deployments that share a Redis never
 * run each other's jobs.
 */
export function bullmqPrefix(env: NodeJS.ProcessEnv = process.env): string {
  const { app, env: name } = resolveKeyspaceSettings(env);
  return `${app}:${name}:jobs`;
}

/** The queues live on the state Redis: a queued job must not be evicted. */
export function bullmqConnection(config: ConfigService): ConnectionOptions {
  return {
    host: config.getOrThrow<string>('REDIS_STATE_HOST'),
    port: config.getOrThrow<number>('REDIS_STATE_PORT'),
    password: config.get<string>('REDIS_STATE_PASSWORD') || undefined,
    connectionName: 'tropis-state-jobs',
  };
}

/** Port options → BullMQ options; `undefined` fields are left out. */
export function toJobsOptions(options: EnqueueOptions): JobsOptions {
  const out: JobsOptions = {};
  if (options.jobId !== undefined) out.jobId = options.jobId;
  if (options.delayMs !== undefined) out.delay = options.delayMs;
  if (options.attempts !== undefined) out.attempts = options.attempts;
  if (options.backoff !== undefined) {
    out.backoff = {
      type: options.backoff.type,
      delay: options.backoff.delayMs,
    };
  }
  if (options.priority !== undefined) out.priority = options.priority;
  if (options.removeOnComplete !== undefined) {
    out.removeOnComplete = keepJobs(options.removeOnComplete);
  }
  if (options.removeOnFail !== undefined) {
    out.removeOnFail = keepJobs(options.removeOnFail);
  }
  return out;
}

/** A retention in BullMQ's terms ({ age } in seconds, { count }). */
export function keepJobs(
  keep: number | boolean | JobRetention,
): number | boolean | { age: number; count?: number } {
  if (typeof keep !== 'object') return keep;
  return keep.count === undefined
    ? { age: keep.ageSeconds }
    : { age: keep.ageSeconds, count: keep.count };
}
