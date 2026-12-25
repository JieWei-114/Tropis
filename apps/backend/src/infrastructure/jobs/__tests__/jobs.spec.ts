import type { ConfigService } from '@nestjs/config';
import type { DiscoveryService, Reflector } from '@nestjs/core';
import { BullmqJobsAdapter } from '../adapters/bullmq/bullmq-jobs.adapter';
import type { BullmqQueues } from '../adapters/bullmq/bullmq-queues';
import { DelayedError, UnrecoverableError, WaitingError, Worker } from 'bullmq';
import {
  BullmqWorkersService,
  JOB_SHUTDOWN_GRACE_MS,
  JobTimeoutError,
  OUTAGE_MAX_MS,
  OUTAGE_RETRY_MAX_MS,
  withJobTimeout,
} from '../adapters/bullmq/bullmq-workers.service';
import { bullmqPrefix } from '../adapters/bullmq/bullmq-options';
import {
  NOTIFICATION_QUEUE,
  QUEUE_NOTIFICATION,
} from '../../../foundation/notification/constants/notification.constants';
import {
  OUTBOX_MAINTENANCE_QUEUE,
  QUEUE_OUTBOX_MAINTENANCE,
} from '../../outbox/outbox.constants';
import { CapabilityUnavailableError } from '../../capability';
import { AppError } from '../../../kernel/errors';
import { toTenantId } from '../../../kernel/keyspace';
import { JOB_TENANT_FIELD } from '../job-tenant';
import { JobQueueRegistry, QUEUE_DLQ } from '../jobs.registry';

const workerHandlers: Record<string, (...args: unknown[]) => unknown> = {};
const createdQueues: Record<string, ReturnType<typeof mockQueue>> = {};
jest.mock('bullmq', () => ({
  DelayedError: class DelayedError extends Error {},
  UnrecoverableError: class UnrecoverableError extends Error {},
  WaitingError: class WaitingError extends Error {},
  Queue: jest.fn().mockImplementation((name: string) => {
    createdQueues[name] ??= mockQueue();
    return createdQueues[name];
  }),
  Worker: jest.fn().mockImplementation(() => ({
    on: (event: string, fn: (...args: unknown[]) => unknown) => {
      workerHandlers[event] = fn;
    },
    close: jest.fn().mockResolvedValue(undefined),
  })),
}));

/** Its jobs may run longer than a shutdown waits. */
const QUEUE_SLOW = 'slow';

function registry(): JobQueueRegistry {
  const r = new JobQueueRegistry();
  r.register(NOTIFICATION_QUEUE);
  r.register(OUTBOX_MAINTENANCE_QUEUE);
  r.register({
    name: QUEUE_SLOW,
    defaults: {},
    deadLetter: true,
    processing: { concurrency: 1, lockDurationMs: 420_000, timeoutMs: 360_000 },
  });
  return r;
}

const mockQueue = () => ({
  add: jest.fn().mockResolvedValue({ id: 'job-1' }),
  getWaitingCount: jest.fn().mockResolvedValue(2),
  getActiveCount: jest.fn().mockResolvedValue(1),
  getCompletedCount: jest.fn().mockResolvedValue(10),
  getFailedCount: jest.fn().mockResolvedValue(0),
  getJobCounts: jest.fn().mockResolvedValue({ waiting: 0, delayed: 0 }),
  close: jest.fn().mockResolvedValue(undefined),
  isPaused: jest.fn().mockResolvedValue(false),
});

const ACME = { scope: 'tenant', tenantId: 'acme' };

describe('BullmqJobsAdapter', () => {
  let queues: Record<string, ReturnType<typeof mockQueue>>;
  let adapter: BullmqJobsAdapter;

  beforeEach(() => {
    queues = {
      [QUEUE_NOTIFICATION]: mockQueue(),
      [QUEUE_OUTBOX_MAINTENANCE]: mockQueue(),
      [QUEUE_DLQ]: mockQueue(),
    };
    adapter = new BullmqJobsAdapter(registry(), {
      get: (name: string) => queues[name],
      close: jest.fn(),
    } as unknown as BullmqQueues);
  });

  it("merges caller options over the queue's registered defaults", async () => {
    await expect(
      adapter.enqueue(
        toTenantId('acme'),
        QUEUE_NOTIFICATION,
        'n',
        { a: 1 },
        { priority: 1, jobId: 'welcome-u1', delayMs: 30_000 },
      ),
    ).resolves.toEqual({ id: 'job-1' });
    expect(queues[QUEUE_NOTIFICATION].add).toHaveBeenCalledWith(
      'n',
      { a: 1, [JOB_TENANT_FIELD]: ACME },
      {
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: 100,
        removeOnFail: 500,
        priority: 1,
        jobId: 'welcome-u1',
        delay: 30_000,
      },
    );
  });

  // Reproduces the gap: BullMQ lists state by state, so with a limit the
  // answer had up to five times as many jobs, and not the oldest.
  it('lists the oldest dead jobs, whatever their state', async () => {
    const dead = (id: string, timestamp: number) => ({
      id,
      name: 'n',
      timestamp,
      data: { __sourceQueue: QUEUE_NOTIFICATION, __failReason: 'x' },
    });
    const listed = [dead('b', 2), dead('d', 4), undefined, dead('a', 1)];
    Object.assign(queues[QUEUE_DLQ], {
      getJobs: jest.fn().mockResolvedValue(listed),
    });
    expect((await adapter.deadJobs(2)).map((j) => j.id)).toEqual(['a', 'b']);
  });

  // Reproduces the gap: the operator read "[object Object]".
  it('says why a job died when what it threw was no text', async () => {
    const thrown = { code: 'EENVELOPE' };
    Object.assign(queues[QUEUE_DLQ], {
      getJobs: jest
        .fn()
        .mockResolvedValue([
          { id: 'a', name: 'n', timestamp: 1, data: { __failReason: thrown } },
        ]),
    });
    const [dead] = await adapter.deadJobs(1);
    expect(dead.failReason).toBe('{"code":"EENVELOPE"}');
  });

  // Reproduces the gap: a replayed job was kept in Redis for ever.
  it("replays a dead job under its queue's retention", async () => {
    Object.assign(queues[QUEUE_DLQ], {
      getJob: jest.fn().mockResolvedValue({
        name: 'n',
        data: {
          a: 1,
          __sourceQueue: QUEUE_NOTIFICATION,
          __sourceOpts: { attempts: 7 },
        },
        remove: jest.fn().mockResolvedValue(undefined),
      }),
    });
    await adapter.redriveDeadJob('dead-1');
    expect(queues[QUEUE_NOTIFICATION].add).toHaveBeenCalledWith(
      'n',
      { a: 1 },
      expect.objectContaining({
        attempts: 7,
        removeOnComplete: 100,
        removeOnFail: 500,
      }),
    );
  });

  it('rejects an enqueue whose tenant went missing', async () => {
    await expect(
      adapter.enqueue(undefined as never, QUEUE_NOTIFICATION, 'n', {}),
    ).rejects.toMatchObject({ code: 'TENANT_INVALID' });
    expect(queues[QUEUE_NOTIFICATION].add).not.toHaveBeenCalled();
  });

  it('marks a job of no tenant as global', async () => {
    await adapter.enqueue(null, QUEUE_NOTIFICATION, 'n', {});
    expect(queues[QUEUE_NOTIFICATION].add).toHaveBeenCalledWith(
      'n',
      { [JOB_TENANT_FIELD]: { scope: 'global' } },
      expect.anything(),
    );
  });
});

describe('BullmqWorkersService', () => {
  class Handler {
    process = jest.fn().mockResolvedValue(undefined);
  }

  beforeEach(() => {
    for (const key of Object.keys(createdQueues)) delete createdQueues[key];
  });

  const start = (queue: string) => {
    const handler = new Handler();
    createdQueues[QUEUE_DLQ] = mockQueue();
    const discovery = {
      getProviders: () => [{ instance: handler, metatype: Handler }],
    } as unknown as DiscoveryService;
    const reflector = { get: () => queue } as unknown as Reflector;
    const config = {
      get: () => undefined,
      getOrThrow: () => 'localhost',
    } as unknown as ConfigService;
    const service = new BullmqWorkersService(
      discovery,
      reflector,
      config,
      registry(),
    );
    service.onApplicationBootstrap();
    return { service, handler, dlq: createdQueues[QUEUE_DLQ] };
  };

  const job = (attemptsMade: number) => ({
    id: 'j1',
    name: 'send-notification',
    data: { userId: 'u1' },
    attemptsMade,
    opts: { attempts: 3, backoff: { type: 'exponential', delay: 2000 } },
  });

  const workerOptions = () =>
    (Worker as unknown as jest.Mock).mock.calls.map(
      (call: unknown[]) => call[2] as Record<string, unknown>,
    );

  it("runs each queue under the keyspace prefix with the queue's concurrency and lock", async () => {
    // Arrange
    (Worker as unknown as jest.Mock).mockClear();

    // Act
    start(QUEUE_NOTIFICATION);
    await new Promise((r) => setImmediate(r));

    // Assert
    expect(bullmqPrefix({ KEYSPACE_APP: 'app', KEYSPACE_ENV: 'staging' })).toBe(
      'app:staging:jobs',
    );
    expect(workerOptions()).toEqual([
      expect.objectContaining({
        prefix: bullmqPrefix(),
        concurrency: NOTIFICATION_QUEUE.processing!.concurrency,
        lockDuration: NOTIFICATION_QUEUE.processing!.lockDurationMs,
      }),
    ]);
  });

  it('also drains jobs left under the unprefixed queue', async () => {
    // Arrange
    (Worker as unknown as jest.Mock).mockClear();
    createdQueues[QUEUE_NOTIFICATION] = mockQueue();
    createdQueues[QUEUE_NOTIFICATION].getJobCounts.mockResolvedValue({
      waiting: 0,
      delayed: 2,
    });

    // Act
    start(QUEUE_NOTIFICATION);
    await new Promise((r) => setImmediate(r));

    // Assert
    expect(workerOptions().map((o) => o.prefix)).toEqual([
      bullmqPrefix(),
      'bull',
    ]);
  });

  it('fails an attempt that outlives its timeout and aborts the handler', async () => {
    // Arrange
    jest.useFakeTimers();
    let signal: AbortSignal | undefined;
    const attempt = withJobTimeout('q', 1_000, (s) => {
      signal = s;
      return new Promise<void>(() => undefined);
    });
    const failed = expect(attempt).rejects.toBeInstanceOf(JobTimeoutError);

    // Act
    await jest.advanceTimersByTimeAsync(1_000);

    // Assert
    await failed;
    expect(signal?.aborted).toBe(true);
    jest.useRealTimers();
  });

  describe('an attempt that fails', () => {
    /** Runs one attempt as the worker does; how BullMQ is told it went. */
    const attempt = async (
      failure: Error,
      over: { attemptsStarted?: number; ageMs?: number; delay?: number } = {},
    ) => {
      (Worker as unknown as jest.Mock).mockClear();
      const { handler } = start(QUEUE_NOTIFICATION);
      handler.process.mockRejectedValue(failure);
      const [, run] = (Worker as unknown as jest.Mock).mock.calls[0] as [
        string,
        (job: unknown, token: string) => Promise<unknown>,
      ];
      const moveToDelayed = jest.fn().mockResolvedValue(undefined);
      const now = Date.now();
      const outcome: unknown = await run(
        {
          ...job(0),
          opts: { ...job(0).opts, delay: over.delay },
          data: { userId: 'u1', [JOB_TENANT_FIELD]: ACME },
          timestamp: now - (over.ageMs ?? 0),
          attemptsStarted: over.attemptsStarted ?? 1,
          moveToDelayed,
        },
        'token-1',
      ).catch((err: unknown) => err);
      const [until, token] = (moveToDelayed.mock.calls[0] ?? []) as [
        number?,
        string?,
      ];
      return {
        outcome,
        token,
        delayMs: until === undefined ? undefined : until - now,
      };
    };
    const down = new CapabilityUnavailableError('mail');

    it('waits, longer each time, while a dependency is unreachable', async () => {
      const first = await attempt(down);
      const fourth = await attempt(down, { attemptsStarted: 4 });
      const late = await attempt(down, { attemptsStarted: 40 });

      expect(first.outcome).toBeInstanceOf(DelayedError);
      expect(first.token).toBe('token-1');
      expect(first.delayMs).toBeLessThan(6_000);
      expect(fourth.delayMs).toBeGreaterThanOrEqual(40_000);
      expect(late.delayMs).toBeLessThan(OUTAGE_RETRY_MAX_MS + 1_000);
    });

    it('spends attempts again once the outage outlasts the limit, so it is seen', async () => {
      const { outcome, delayMs } = await attempt(down, {
        ageMs: OUTAGE_MAX_MS,
      });
      expect(outcome).toBe(down);
      expect(delayMs).toBeUndefined();
    });

    // The file of an export is deleted by a job queued a week ahead.
    it('counts the limit from when a delayed job fell due', async () => {
      const delay = 7 * 24 * 3600_000;
      const due = await attempt(down, { delay, ageMs: delay });
      const late = await attempt(down, { delay, ageMs: delay + OUTAGE_MAX_MS });

      expect(due.outcome).toBeInstanceOf(DelayedError);
      expect(late.outcome).toBe(down);
    });

    it('is not retried when the job itself is wrong, and is retried otherwise', async () => {
      const wrong = await attempt(new AppError('VALIDATION_FAILED'));
      const bug = new Error('bug');
      expect(wrong.outcome).toBeInstanceOf(UnrecoverableError);
      expect((await attempt(bug)).outcome).toBe(bug);
    });
  });

  // A deploy killed them: the lock had to expire first, and the second time the
  // job was dead-lettered.
  it('puts a job back that runs on into a shutdown, without spending an attempt', async () => {
    // Arrange
    jest.useFakeTimers();
    try {
      (Worker as unknown as jest.Mock).mockClear();
      const { service, handler } = start(QUEUE_SLOW);
      handler.process.mockImplementation(
        ({ signal }: { signal: AbortSignal }) =>
          new Promise((_, reject) =>
            signal.addEventListener('abort', () =>
              reject(signal.reason as Error),
            ),
          ),
      );
      const worker = Worker as unknown as jest.Mock;
      const [, run] = worker.mock.calls[0] as [
        string,
        (job: unknown, token: string) => Promise<unknown>,
      ];
      const moveToWait = jest.fn().mockResolvedValue(0);
      const outcome = run(
        {
          ...job(0),
          data: { userId: 'u1', [JOB_TENANT_FIELD]: ACME },
          timestamp: Date.now(),
          attemptsStarted: 1,
          moveToWait,
        },
        'token-1',
      ).catch((err: unknown) => err);
      // As BullMQ: closed once the running job is over.
      const { close } = worker.mock.results[0].value as { close: jest.Mock };
      close.mockReturnValue(outcome);

      // Act
      const stopped = service.onModuleDestroy();
      await jest.advanceTimersByTimeAsync(JOB_SHUTDOWN_GRACE_MS);
      await stopped;

      // Assert
      expect(await outcome).toBeInstanceOf(WaitingError);
      expect(moveToWait).toHaveBeenCalledWith('token-1');
    } finally {
      jest.useRealTimers();
    }
  });

  it('refuses a queue whose lock would not outlast its timeout', () => {
    expect(() =>
      new JobQueueRegistry().register({
        name: 'slow',
        defaults: {},
        deadLetter: false,
        processing: {
          concurrency: 1,
          lockDurationMs: 10_000,
          timeoutMs: 10_000,
        },
      }),
    ).toThrow(/timeoutMs below lockDurationMs/);
  });

  // Reproduces the gap: a shutdown closed the queues under the copy, and the
  // failed job was in no list anybody looks at.
  it('finishes a copy to the DLQ before it closes the queues', async () => {
    const { service, dlq } = start(QUEUE_NOTIFICATION);
    let written!: () => void;
    dlq.add.mockReturnValue(new Promise<void>((r) => (written = r)));
    workerHandlers.failed(job(3), new Error('smtp down'));

    const stopped = service.onModuleDestroy();
    await new Promise((r) => setImmediate(r));
    expect(dlq.close).not.toHaveBeenCalled();
    written();
    await stopped;
    expect(dlq.close).toHaveBeenCalled();
  });

  it('moves a job to the DLQ once its last attempt fails', async () => {
    const { dlq } = start(QUEUE_NOTIFICATION);
    await workerHandlers.failed(job(3), new Error('smtp down'));
    await new Promise((r) => setImmediate(r));

    expect(dlq.add).toHaveBeenCalledWith(
      'send-notification',
      {
        userId: 'u1',
        __sourceQueue: QUEUE_NOTIFICATION,
        __sourceJobId: 'j1',
        __sourceOpts: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 2000 },
        },
        __failReason: 'smtp down',
        __attemptsMade: 3,
      },
      // Kept 14 days for an operator to replay, not forever: a job holds
      // whatever its producer put in it.
      {
        removeOnComplete: { age: 14 * 24 * 3600 },
        removeOnFail: { age: 14 * 24 * 3600 },
      },
    );
  });

  it.each([
    ['a job with attempts left', QUEUE_NOTIFICATION, 1],
    ['a queue registered without deadLetter', QUEUE_OUTBOX_MAINTENANCE, 3],
  ])('does not dead-letter %s', async (_what, queue, attemptsMade) => {
    const { dlq } = start(queue);
    await workerHandlers.failed(job(attemptsMade), new Error('flaky'));
    await new Promise((r) => setImmediate(r));
    expect(dlq.add).not.toHaveBeenCalled();
  });

  it('dead-letters a permanently failed job at once, attempts left or not', async () => {
    const { dlq } = start(QUEUE_NOTIFICATION);
    const permanent = Object.assign(new Error('invalid recipient'), {
      name: 'UnrecoverableError',
    });
    await workerHandlers.failed(job(1), permanent);
    await new Promise((r) => setImmediate(r));
    expect(dlq.add).toHaveBeenCalled();
  });
});
