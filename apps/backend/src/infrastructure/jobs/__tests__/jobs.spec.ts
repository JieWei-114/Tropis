import type { ConfigService } from '@nestjs/config';
import type { DiscoveryService, Reflector } from '@nestjs/core';
import { BullmqJobsAdapter } from '../adapters/bullmq/bullmq-jobs.adapter';
import type { BullmqQueues } from '../adapters/bullmq/bullmq-queues';
import { DelayedError, UnrecoverableError, Worker } from 'bullmq';
import {
  BullmqWorkersService,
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
import { runGlobal, runInTenant } from '../../../kernel/tenant/tenant.context';
import { JOB_TENANT_FIELD } from '../job-tenant';
import {
  JobQueueRegistry,
  QUEUE_DLQ,
  UnknownJobQueueError,
} from '../jobs.registry';

const workerHandlers: Record<string, (...args: unknown[]) => unknown> = {};
const createdQueues: Record<string, ReturnType<typeof mockQueue>> = {};
jest.mock('bullmq', () => ({
  DelayedError: class DelayedError extends Error {},
  UnrecoverableError: class UnrecoverableError extends Error {},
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

function registry(): JobQueueRegistry {
  const r = new JobQueueRegistry();
  r.register(NOTIFICATION_QUEUE);
  r.register(OUTBOX_MAINTENANCE_QUEUE);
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
  client: Promise.resolve({ ping: jest.fn().mockResolvedValue('PONG') }),
});

const ACME = { scope: 'tenant', tenantId: 'acme' };
const inAcme = <T>(fn: () => T): T => runInTenant(toTenantId('acme'), fn);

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

  it("applies the queue's registered defaults", async () => {
    await expect(
      adapter.enqueue(
        toTenantId('acme'),
        QUEUE_NOTIFICATION,
        'send-notification',
        {
          a: 1,
        },
      ),
    ).resolves.toEqual({ id: 'job-1' });
    expect(queues[QUEUE_NOTIFICATION].add).toHaveBeenCalledWith(
      'send-notification',
      { a: 1, [JOB_TENANT_FIELD]: ACME },
      {
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: 100,
        removeOnFail: 500,
      },
    );
  });

  it('merges caller options over the defaults', async () => {
    await adapter.enqueue(
      toTenantId('acme'),
      QUEUE_NOTIFICATION,
      'n',
      {},
      {
        priority: 1,
        jobId: 'welcome-u1',
        delayMs: 30_000,
      },
    );
    expect(queues[QUEUE_NOTIFICATION].add).toHaveBeenCalledWith(
      'n',
      { [JOB_TENANT_FIELD]: ACME },
      expect.objectContaining({
        priority: 1,
        jobId: 'welcome-u1',
        delay: 30_000,
        attempts: 3,
      }),
    );
  });

  it('uses the outbox-maintenance defaults for that queue', async () => {
    await adapter.enqueue(
      toTenantId('acme'),
      QUEUE_OUTBOX_MAINTENANCE,
      'sweep',
      {},
    );
    expect(queues[QUEUE_OUTBOX_MAINTENANCE].add).toHaveBeenCalledWith(
      'sweep',
      { [JOB_TENANT_FIELD]: ACME },
      expect.objectContaining({ attempts: 1, removeOnComplete: 10 }),
    );
  });

  it('rejects an unregistered queue', async () => {
    await expect(
      adapter.enqueue(toTenantId('acme'), 'nope', 'x', {}),
    ).rejects.toBeInstanceOf(UnknownJobQueueError);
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

  it('returns queue counts', async () => {
    await expect(adapter.counts(QUEUE_NOTIFICATION)).resolves.toEqual({
      waiting: 2,
      active: 1,
      completed: 10,
      failed: 0,
    });
  });

  it('reports up when the queue connection answers', async () => {
    await expect(adapter.health()).resolves.toEqual({
      status: 'up',
      adapter: 'bullmq',
    });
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
    return { handler, dlq: createdQueues[QUEUE_DLQ] };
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
      over: { attemptsStarted?: number; ageMs?: number } = {},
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

    it('is not retried when the job itself is wrong, and is retried otherwise', async () => {
      const wrong = await attempt(new AppError('VALIDATION_FAILED'));
      const bug = new Error('bug');
      expect(wrong.outcome).toBeInstanceOf(UnrecoverableError);
      expect((await attempt(bug)).outcome).toBe(bug);
    });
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
      },
      // Kept 14 days for an operator to replay, not forever: a job holds
      // whatever its producer put in it.
      {
        removeOnComplete: { age: 14 * 24 * 3600 },
        removeOnFail: { age: 14 * 24 * 3600 },
      },
    );
  });

  it('leaves a job with attempts left to BullMQ retries', async () => {
    const { dlq } = start(QUEUE_NOTIFICATION);
    await workerHandlers.failed(job(1), new Error('flaky'));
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

  it('does not dead-letter queues registered without deadLetter', async () => {
    const { dlq } = start(QUEUE_OUTBOX_MAINTENANCE);
    await workerHandlers.failed(job(3), new Error('boom'));
    await new Promise((r) => setImmediate(r));
    expect(dlq.add).not.toHaveBeenCalled();
  });
});
