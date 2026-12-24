import { SpanKind } from '@opentelemetry/api';
import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import {
  installTracing,
  TRACE_ID,
  TRACEPARENT,
} from '../../../kernel/observability/__tests__/harness';
import { runInExtractedSpan } from '../../../kernel/observability/propagation';
import { OutboxService, retryDelayMs } from '../outbox.service';
import { Outbox, OutboxHead, OutboxStatus } from '../outbox.schema';

const otel = installTracing();
afterAll(() => otel.shutdown());

describe('OutboxService', () => {
  let service: OutboxService;
  let model: {
    create: jest.Mock;
    updateOne: jest.Mock;
    updateMany: jest.Mock;
    distinct: jest.Mock;
  };
  let heads: {
    updateOne: jest.Mock;
    bulkWrite: jest.Mock;
    findOneAndUpdate: jest.Mock;
  };

  beforeEach(async () => {
    model = {
      create: jest.fn().mockResolvedValue([]),
      updateOne: jest
        .fn()
        .mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 2 }),
      distinct: jest.fn(() => ({ exec: () => Promise.resolve(['user-1']) })),
    };
    let v = 0;
    heads = {
      updateOne: jest.fn().mockResolvedValue({}),
      bulkWrite: jest.fn().mockResolvedValue({ upsertedCount: 0 }),
      findOneAndUpdate: jest.fn(() => {
        v += 1;
        const head = { v };
        return { lean: () => ({ exec: () => Promise.resolve(head) }) };
      }),
    };
    const module = await Test.createTestingModule({
      providers: [
        OutboxService,
        { provide: getModelToken(Outbox.name), useValue: model },
        { provide: getModelToken(OutboxHead.name), useValue: heads },
      ],
    }).compile();
    service = module.get(OutboxService);
  });

  it('writes the event attributes, including the caller trace context', async () => {
    const id = await runInExtractedSpan(
      { traceparent: TRACEPARENT },
      'POST /api/users',
      { kind: SpanKind.SERVER },
      () =>
        service.write({
          topic: 't',
          aggregateId: 'user-1',
          type: 'test.thing.recorded',
          tenantId: 'acme',
          data: { userId: 'user-1' },
        }),
    );

    const [[row]] = model.create.mock.calls[0] as [
      [
        {
          aggregateId: string;
          payload: unknown;
          event: { time: unknown; traceparent: string };
        },
      ],
      unknown,
    ];
    expect(row.aggregateId).toBe('user-1');
    expect(row.payload).toEqual({ userId: 'user-1' });
    expect(row.event).toMatchObject({
      id,
      type: 'test.thing.recorded',
      subject: 'user-1',
      tenantId: 'acme',
      schemaVersion: '1',
    });
    expect(row.event.time).toBeInstanceOf(Date);
    expect(row.event.traceparent).toMatch(new RegExp(`^00-${TRACE_ID}-`));
  });

  // The event contracts (proto/events/v1) are checked where an event enters
  // the system, in the caller's transaction, not when the relay sends it.
  describe('event contracts', () => {
    const created = {
      userId: 'user-1',
      tenantId: 'acme',
      name: 'Ada',
      email: 'ada@example.com',
    };

    it('stores a contracted payload as the contract writes it', async () => {
      await service.write({
        topic: 'user-events',
        aggregateId: 'user-1',
        type: 'identity.user.updated',
        tenantId: 'acme',
        data: { ...created, age: undefined, loginCount: 0, roles: [] },
      });

      const [[row]] = model.create.mock.calls[0] as [[{ payload: unknown }]];
      expect(row.payload).toEqual({ ...created, loginCount: 0, roles: [] });
    });

    it.each([
      [
        'data that does not match',
        { data: { ...created, nickname: 'ada' } },
        /identity\.user\.created: data does not match/,
      ],
      [
        'another topic than its contract names',
        { topic: 'analytics-events' },
        'identity.user.created belongs on topic user-events',
      ],
    ])('refuses %s, writing nothing', async (_what, wrong, message) => {
      await expect(
        service.write({
          topic: 'user-events',
          aggregateId: 'user-1',
          type: 'identity.user.created',
          tenantId: 'acme',
          data: created,
          ...wrong,
        }),
      ).rejects.toThrow(message);
      expect(model.create).not.toHaveBeenCalled();
      expect(heads.findOneAndUpdate).not.toHaveBeenCalled();
    });
  });

  it('markFailed schedules the next attempt with jittered exponential backoff', async () => {
    const before = Date.now();
    const status = await service.markFailed(
      { _id: new Types.ObjectId(), attempts: 2 } as never,
      'pulsar unreachable',
      5,
    );

    expect(status).toBe(OutboxStatus.FAILED);
    const [, update] = model.updateOne.mock.calls[0] as [
      unknown,
      { $set: { attempts: number; nextAttemptAt: Date; status: string } },
    ];
    expect(update.$set.attempts).toBe(3);
    // Third attempt => 5s * 2^2 = 20s out, ±25 %.
    const delay = update.$set.nextAttemptAt.getTime() - before;
    expect(delay).toBeGreaterThanOrEqual(15_000);
    expect(delay).toBeLessThan(26_000);
    // The jitter spreads rows that failed together.
    expect(retryDelayMs(1, () => 0)).toBe(3_750);
    expect(retryDelayMs(1, () => 1)).toBe(6_250);
  });

  it.each([
    ['a rejected row on its first attempt', 0, true],
    ['a row on its last attempt', 4, false],
  ])('markFailed moves %s to DEAD', async (_what, attempts, permanent) => {
    const status = await service.markFailed(
      { _id: new Types.ObjectId(), attempts } as never,
      'boom',
      5,
      { permanent },
    );
    expect(status).toBe(OutboxStatus.DEAD);
    const [, update] = model.updateOne.mock.calls[0] as [
      unknown,
      { $set: { status: string; nextAttemptAt: Date | null } },
    ];
    expect(update.$set).toMatchObject({
      status: OutboxStatus.DEAD,
      nextAttemptAt: null,
    });
  });

  it('marks a row failed or dispatched only while it is still open', async () => {
    const open = { $in: [OutboxStatus.PENDING, OutboxStatus.FAILED] };
    model.updateOne.mockResolvedValueOnce({
      matchedCount: 0,
      modifiedCount: 0,
    });

    const status = await service.markFailed(
      { _id: new Types.ObjectId(), attempts: 0 } as never,
      'late timeout',
      5,
    );
    await service.markDispatched(new Types.ObjectId().toString());

    expect(status).toBeNull();
    const filters = model.updateOne.mock.calls.map(
      ([filter]: [{ status: unknown }]) => filter.status,
    );
    expect(filters).toEqual([open, open]);
  });

  it('redrive puts only DEAD rows back with a fresh budget and requeues their heads', async () => {
    await expect(service.redrive({ aggregateId: 'user-1' })).resolves.toBe(2);
    const [filter, update] = model.updateMany.mock.calls[0] as [
      Record<string, unknown>,
      { $set: Record<string, unknown> },
    ];
    expect(filter).toEqual({
      aggregateId: 'user-1',
      status: OutboxStatus.DEAD,
    });
    expect(update.$set).toEqual({
      status: OutboxStatus.PENDING,
      attempts: 0,
      nextAttemptAt: null,
    });
    expect(heads.bulkWrite).toHaveBeenCalledWith(
      [
        {
          updateOne: {
            filter: { _id: 'user-1' },
            update: {
              $set: { dueAt: expect.any(Date) as unknown },
              $inc: { v: 1 },
            },
            upsert: true,
          },
        },
      ],
      { ordered: false },
    );
  });

  it('skip moves only DEAD rows to SKIPPED, and refuses a malformed row id', async () => {
    const id = new Types.ObjectId().toString();
    await service.skip({ id });
    const [filter, update] = model.updateMany.mock.calls[0] as [
      { _id: Types.ObjectId; status: string },
      { $set: { status: string; skippedAt: Date } },
    ];
    expect(filter._id.toString()).toBe(id);
    expect(filter.status).toBe(OutboxStatus.DEAD);
    expect(update.$set.status).toBe(OutboxStatus.SKIPPED);
    await expect(service.skip({ id: 'nope' })).rejects.toThrow(
      'Invalid outbox row id',
    );
  });

  // Reproduces #12: rows of one aggregate were ordered by the writing pod's
  // clock; the order is now the head version each write took in its
  // transaction.
  it('takes the aggregate head in the transaction of the row, as its seq', async () => {
    const session = { id: 'tx' };
    const input = {
      topic: 't',
      aggregateId: 'agg-1',
      type: 'x.y.recorded',
      tenantId: 'acme',
      data: {},
    };

    await service.write(input, session as never);
    await expect(service.write({ ...input, id: 'evt-9' })).resolves.toBe(
      'evt-9',
    );

    expect(heads.findOneAndUpdate).toHaveBeenNthCalledWith(
      1,
      { _id: 'agg-1' },
      { $setOnInsert: { dueAt: expect.any(Date) as unknown }, $inc: { v: 1 } },
      { upsert: true, returnDocument: 'after', projection: { v: 1 }, session },
    );
    expect(heads.findOneAndUpdate.mock.invocationCallOrder[0]).toBeLessThan(
      model.create.mock.invocationCallOrder[0],
    );
    const seqs = model.create.mock.calls.map(
      ([[row]]: [[{ seq: number }]]) => row.seq,
    );
    expect(seqs).toEqual([1, 2]);
  });

  // Reproduces the unbounded growth: dispatched and skipped rows were kept
  // forever and every poll scanned the open backlog.
  it('gives terminal rows an expiry for the retention TTL', async () => {
    const before = Date.now();
    await service.markDispatched(new Types.ObjectId().toString());
    const [, update] = model.updateOne.mock.calls[0] as [
      unknown,
      { $set: { expireAt: Date } },
    ];
    expect(update.$set.expireAt.getTime() - before).toBeGreaterThanOrEqual(
      7 * 24 * 60 * 60 * 1000 - 1000,
    );

    await service.skip({ aggregateId: 'agg' });
    const [, skipped] = model.updateMany.mock.calls[0] as [
      unknown,
      { $set: { expireAt: Date } },
    ];
    expect(skipped.$set.expireAt).toBeInstanceOf(Date);
  });
});
