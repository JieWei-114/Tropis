import { randomUUID } from 'crypto';
import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  DEFAULT_EVENT_SCHEMA_VERSION,
  contractFor,
  encodeEventData,
} from '@tropis/contracts-events';
import { injectTraceContext } from '../../kernel/observability/propagation';
import type { DocumentsTransaction } from '../documents/documents.port';
import { assertIndexes } from '../documents/indexes';
import { sessionOf } from '../documents/transaction';
import {
  OPEN_STATUSES,
  Outbox,
  OutboxDocument,
  OutboxHead,
  OutboxHeadDocument,
  OutboxStatus,
  type OutboxEvent,
} from './outbox.schema';
import {
  DEFAULT_OUTBOX_RETENTION_DAYS,
  MAX_ATTEMPTS,
  RETRY_BACKOFF_BASE_MS,
} from './outbox.constants';
import { OUTBOX_HEAD_DUE_INDEX, OUTBOX_INDEXES } from './outbox.indexes';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Documents per round trip when the sweep walks rows or heads. */
const REPAIR_BATCH = 500;

/** How often settling a head starts over because the head has changed. */
const SETTLE_ATTEMPTS = 3;

/** The backoff before attempt `attempts + 1`: exponential, ±25 % jitter. */
export function retryDelayMs(attempts: number, random = Math.random): number {
  const base = RETRY_BACKOFF_BASE_MS * Math.pow(2, attempts - 1);
  return Math.round(base * (0.75 + random() * 0.5));
}

/** Groups an async iterable into arrays of up to `size`. */
async function* batches<T>(
  source: AsyncIterable<T>,
  size: number,
): AsyncGenerator<T[]> {
  let batch: T[] = [];
  for await (const item of source) {
    batch.push(item);
    if (batch.length >= size) {
      yield batch;
      batch = [];
    }
  }
  if (batch.length) yield batch;
}

/** What a caller enqueues: one event, published to `topic` after commit. */
export interface OutboxEventInput {
  topic: string;
  /** Events of one aggregate are published in the order they were written. */
  aggregateId: string;
  /** `<domain>.<entity>.<past-tense>` (or the registry name in @tropis/shared). */
  type: string;
  /** null: a platform event, which belongs to no tenant. */
  tenantId: string | null;
  /** The event's `data`, published as the message body. */
  data: Record<string, unknown>;
  /** Defaults to aggregateId. */
  subject?: string;
  /** Defaults to a new UUID; pass a domain id to make it the event id. */
  id?: string;
  schemaVersion?: string;
}

/** Row selector for the operator actions. */
export type OutboxRowFilter = { id: string } | { aggregateId: string };

/**
 * The outbox table and its per-aggregate heads (outbox.schema.ts). Rows
 * that reach a terminal state are kept for OUTBOX_RETENTION_DAYS (TTL on
 * `expireAt`), then deleted by MongoDB.
 */
@Injectable()
export class OutboxService {
  private readonly retentionMs: number;

  constructor(
    @InjectModel(Outbox.name)
    private readonly outboxModel: Model<OutboxDocument>,
    @InjectModel(OutboxHead.name)
    private readonly headModel: Model<OutboxHeadDocument>,
    @Optional() config?: ConfigService,
  ) {
    const days = Number(
      config?.get<number>(
        'OUTBOX_RETENTION_DAYS',
        DEFAULT_OUTBOX_RETENTION_DAYS,
      ) ?? DEFAULT_OUTBOX_RETENTION_DAYS,
    );
    this.retentionMs = days * DAY_MS;
  }

  /**
   * Fails when the Mongo migrations have not built the outbox indexes: the
   * relay's per-row query and the candidate query would scan, and terminal
   * rows would never expire. Called by the relay before its first poll.
   */
  async assertIndexes(): Promise<void> {
    await assertIndexes(this.outboxModel, OUTBOX_INDEXES);
    await assertIndexes(this.headModel, [OUTBOX_HEAD_DUE_INDEX]);
  }

  /**
   * Calls `onWork` when an aggregate gets its first open row, so a new event
   * leaves at once instead of at the next poll. Only head inserts count: the
   * relay's own head updates would wake it in a loop while the broker is
   * down. A hint, not the source of truth: polling finds anything a closed
   * or late stream missed, so there is no resume token.
   */
  watchHeads(onWork: () => void, onClosed: (err: unknown) => void) {
    const stream = this.headModel.watch(
      [{ $match: { operationType: 'insert' } }, { $project: { _id: 1 } }],
      { batchSize: 100 },
    );
    stream.on('change', onWork);
    stream.on('error', onClosed);
    return { close: () => stream.close().catch(() => undefined) };
  }

  private expiry(from = Date.now()): Date {
    return new Date(from + this.retentionMs);
  }

  /**
   * Call inside the business write's DocumentsPort.withTransaction, with its
   * `tx`: both commit or roll back together, so no event is lost or invented. The
   * event attributes, including the caller's trace context, are fixed here.
   * Returns the event id.
   */
  async write(
    input: OutboxEventInput,
    tx?: DocumentsTransaction,
  ): Promise<string> {
    const payload = contractedPayload(input);
    const session = sessionOf(tx);
    const carrier = injectTraceContext({});
    const event: OutboxEvent = {
      id: input.id ?? randomUUID(),
      type: input.type,
      subject: input.subject ?? input.aggregateId,
      ...(input.tenantId === null ? {} : { tenantId: input.tenantId }),
      time: new Date(),
      schemaVersion: input.schemaVersion ?? DEFAULT_EVENT_SCHEMA_VERSION,
    };
    if (carrier.traceparent) event.traceparent = carrier.traceparent;
    if (carrier.tracestate) event.tracestate = carrier.tracestate;
    // The head first: a relay that retires the head after this write cannot
    // match its version, so the row is never left without one. Its new `v`
    // is the row's `seq`: writes to one aggregate serialize on this head
    // document, so `seq` follows their commit order.
    const head = await this.headModel
      .findOneAndUpdate(
        { _id: input.aggregateId },
        { $setOnInsert: { dueAt: event.time }, $inc: { v: 1 } },
        {
          upsert: true,
          returnDocument: 'after',
          projection: { v: 1 },
          ...(session ? { session } : {}),
        },
      )
      .lean()
      .exec();
    await this.outboxModel.create(
      [
        {
          aggregateId: input.aggregateId,
          seq: head?.v,
          topic: input.topic,
          payload,
          event,
        },
      ],
      session ? { session } : {},
    );
    return event.id;
  }

  /**
   * Aggregates whose head row is due, longest-waiting first: read from the
   * heads by `dueAt` (an index range), never from the row backlog.
   *
   * An aggregate is due when its head row is PENDING, or FAILED with its
   * backoff elapsed. A DEAD head blocks the aggregate until an operator
   * redrives or skips it; a FAILED head that is not yet due blocks it until
   * then. Selecting on the head row is what keeps per-aggregate order: none
   * of an aggregate's later events can leave while an earlier one waits.
   */
  async dueAggregates(limit: number, now = new Date()): Promise<string[]> {
    const heads = await this.headModel
      .find({ dueAt: { $lte: now } }, { _id: 1 })
      .sort({ dueAt: 1 })
      .limit(limit)
      .lean()
      .exec();
    return heads.map((h) => h._id);
  }

  /**
   * Re-derives an aggregate's head from its rows, after the relay worked on
   * it: retired when no row is open and none was written since, otherwise due
   * when its head row is. Both only while the head is still the one read: the
   * caller may have lost its lease meanwhile, and a head put back for a row
   * another relay has finished would hold the aggregate for good. A head that
   * keeps changing stays due and is settled after the next poll.
   */
  async settleHead(aggregateId: string): Promise<void> {
    for (let attempt = 0; attempt < SETTLE_ATTEMPTS; attempt += 1) {
      const head = await this.headModel.findById(aggregateId).lean().exec();
      if (!head) return; // the sweep restores one that a row still needs
      const row = await this.headOf(aggregateId);
      const same = { _id: aggregateId, v: head.v, dueAt: head.dueAt };
      const settled = row
        ? (
            await this.headModel.updateOne(same, {
              $set: { dueAt: dueAtOf(row) },
            })
          ).matchedCount
        : (await this.headModel.deleteOne(same)).deletedCount;
      if (settled > 0) return;
    }
  }

  /**
   * Repairs the heads from the rows: every aggregate with a PENDING or
   * FAILED row gets a head (a head lost to a crash), and a head waiting out
   * a backoff is re-derived from its rows (rows changed by hand). Both walk
   * cursors in batches of REPAIR_BATCH, so the work is bounded per round
   * trip whatever the backlog. A DEAD-blocked head (dueAt null) is left
   * alone: only redrive or skip unblocks it, and both requeue it. Run by the
   * sweep once a minute and by each relay's first poll.
   */
  async repairHeads(now = new Date()): Promise<number> {
    let repaired = 0;
    const open = this.outboxModel
      .aggregate<{ _id: string; seq: number | null }>([
        {
          $match: {
            status: { $in: [OutboxStatus.PENDING, OutboxStatus.FAILED] },
          },
        },
        { $group: { _id: '$aggregateId', seq: { $max: '$seq' } } },
      ])
      .allowDiskUse(true)
      .cursor({ batchSize: REPAIR_BATCH });
    for await (const batch of batches<{ _id: string; seq: number | null }>(
      open,
      REPAIR_BATCH,
    )) {
      const res = await this.headModel.bulkWrite(
        batch.map(({ _id, seq }) => ({
          updateOne: {
            filter: { _id: String(_id) },
            // `v` goes on from the open rows: the next write takes its `seq`
            // from it and must not go out before them.
            update: { $setOnInsert: { dueAt: now, v: seq ?? 0 } },
            upsert: true,
          },
        })),
        { ordered: false },
      );
      repaired += res.upsertedCount ?? 0;
    }
    const waiting = this.headModel
      .find({ dueAt: { $gt: now } }, { _id: 1 })
      .lean()
      .cursor({ batchSize: REPAIR_BATCH });
    for await (const batch of batches(waiting, REPAIR_BATCH)) {
      const rows = await this.headsOf(batch.map(({ _id }) => _id));
      const due = batch.flatMap(({ _id }) => {
        const row = rows.get(_id);
        const dueAt = row ? dueAtOf(row) : now;
        return dueAt && dueAt.getTime() <= now.getTime()
          ? [{ _id, dueAt }]
          : [];
      });
      if (!due.length) continue;
      await this.headModel.bulkWrite(
        due.map(({ _id, dueAt }) => ({
          updateOne: {
            filter: { _id, dueAt: { $gt: now } },
            update: { $set: { dueAt } },
          },
        })),
        { ordered: false },
      );
      repaired += due.length;
    }
    return repaired;
  }

  /** Puts the heads of these aggregates in line now (after an operator action). */
  private async requeue(aggregateIds: readonly string[]): Promise<void> {
    if (!aggregateIds.length) return;
    const now = new Date();
    await this.headModel.bulkWrite(
      aggregateIds.map((id) => ({
        updateOne: {
          filter: { _id: id },
          update: { $set: { dueAt: now }, $inc: { v: 1 } },
          upsert: true,
        },
      })),
      { ordered: false },
    );
  }

  /** The aggregate's oldest open row, read fresh (the caller holds its lease). */
  headOf(aggregateId: string): Promise<OutboxDocument | null> {
    return this.outboxModel
      .findOne({ aggregateId, status: { $in: OPEN_STATUSES } })
      .sort({ seq: 1, createdAt: 1, _id: 1 })
      .exec();
  }

  /** headOf for many aggregates in one query. */
  private async headsOf(
    aggregateIds: readonly string[],
  ): Promise<Map<string, HeadRow>> {
    const rows = await this.outboxModel
      .aggregate<HeadRow & { _id: string }>([
        {
          $match: {
            aggregateId: { $in: [...aggregateIds] },
            status: { $in: OPEN_STATUSES },
          },
        },
        { $sort: { aggregateId: 1, seq: 1, createdAt: 1, _id: 1 } },
        {
          $group: {
            _id: '$aggregateId',
            status: { $first: '$status' },
            nextAttemptAt: { $first: '$nextAttemptAt' },
          },
        },
      ])
      .exec();
    return new Map(rows.map((row) => [row._id, row]));
  }

  async markDispatched(id: string): Promise<void> {
    await this.outboxModel.updateOne(
      {
        _id: id,
        status: { $in: [OutboxStatus.PENDING, OutboxStatus.FAILED] },
      },
      {
        $set: {
          status: OutboxStatus.DISPATCHED,
          dispatchedAt: new Date(),
          nextAttemptAt: null,
          expireAt: this.expiry(),
        },
      },
    );
  }

  /**
   * Records a failed publish: FAILED with jittered exponential backoff, or
   * DEAD once `maxAttempts` attempts have failed, or at once for a
   * `permanent` failure (the broker rejected the message itself). Returns
   * the status written, or null when the row had already left
   * PENDING/FAILED (another instance published it), which is then left as
   * it is.
   */
  async markFailed(
    row: Pick<OutboxDocument, '_id' | 'attempts'>,
    error: string,
    maxAttempts = MAX_ATTEMPTS,
    options: { permanent?: boolean } = {},
  ): Promise<OutboxStatus.FAILED | OutboxStatus.DEAD | null> {
    const attempts = (row.attempts ?? 0) + 1;
    const dead = options.permanent === true || attempts >= maxAttempts;
    const delayMs = retryDelayMs(attempts);
    const res = await this.outboxModel.updateOne(
      {
        _id: row._id,
        status: { $in: [OutboxStatus.PENDING, OutboxStatus.FAILED] },
      },
      {
        $set: {
          status: dead ? OutboxStatus.DEAD : OutboxStatus.FAILED,
          attempts,
          lastError: error,
          nextAttemptAt: dead ? null : new Date(Date.now() + delayMs),
        },
      },
    );
    if (res.matchedCount === 0) return null;
    return dead ? OutboxStatus.DEAD : OutboxStatus.FAILED;
  }

  /**
   * Moves FAILED rows at or past the retry ceiling to DEAD. markFailed does
   * this itself; the sweep catches rows that reached the ceiling under a
   * different limit.
   */
  async deadLetterExhausted(maxAttempts = MAX_ATTEMPTS): Promise<number> {
    const res = await this.outboxModel.updateMany(
      { status: OutboxStatus.FAILED, attempts: { $gte: maxAttempts } },
      { $set: { status: OutboxStatus.DEAD, nextAttemptAt: null } },
    );
    return res.modifiedCount ?? 0;
  }

  /** DEAD rows, oldest first, for an operator to inspect. */
  listDead(limit = 50): Promise<OutboxDocument[]> {
    return this.outboxModel
      .find({ status: OutboxStatus.DEAD })
      .sort({ createdAt: 1, _id: 1 })
      .limit(limit)
      .exec();
  }

  /**
   * Operator action: puts DEAD rows (one row, or every DEAD row of an
   * aggregate) back to PENDING with a fresh attempt budget. Use it once the
   * cause is fixed. Returns how many rows were redriven.
   */
  async redrive(filter: OutboxRowFilter): Promise<number> {
    const selector = { ...this.selector(filter), status: OutboxStatus.DEAD };
    const aggregates = await this.aggregatesOf(selector);
    const res = await this.outboxModel.updateMany(selector, {
      $set: {
        status: OutboxStatus.PENDING,
        attempts: 0,
        nextAttemptAt: null,
      },
    });
    await this.requeue(aggregates);
    return res.modifiedCount ?? 0;
  }

  /**
   * Operator action: gives up DEAD rows (one row, or every DEAD row of an
   * aggregate) so the aggregate's later events can flow. The event is never
   * published; consumers must tolerate the gap. Returns how many were skipped.
   */
  async skip(filter: OutboxRowFilter): Promise<number> {
    const selector = { ...this.selector(filter), status: OutboxStatus.DEAD };
    const aggregates = await this.aggregatesOf(selector);
    const now = Date.now();
    const res = await this.outboxModel.updateMany(selector, {
      $set: {
        status: OutboxStatus.SKIPPED,
        skippedAt: new Date(now),
        expireAt: this.expiry(now),
      },
    });
    await this.requeue(aggregates);
    return res.modifiedCount ?? 0;
  }

  private async aggregatesOf(
    selector: Record<string, unknown>,
  ): Promise<string[]> {
    return this.outboxModel.distinct('aggregateId', selector).exec();
  }

  /** Current DEAD backlog — exposed so it can be logged/alerted on. */
  countDead(): Promise<number> {
    return this.outboxModel.countDocuments({ status: OutboxStatus.DEAD });
  }

  /**
   * Backlog per status in a single grouped query, so the relay can publish it
   * as a gauge without adding one countDocuments call per status.
   *
   * DISPATCHED and SKIPPED are excluded on purpose: they are terminal history
   * and grow without bound. Statuses with no rows come back as 0 rather than
   * missing, otherwise a cleared backlog would leave the gauge pinned at its
   * last non-zero value.
   */
  async backlogByStatus(): Promise<Record<string, number>> {
    const rows = await this.outboxModel
      .aggregate<{
        _id: OutboxStatus;
        count: number;
      }>([
        { $match: { status: { $in: OPEN_STATUSES } } },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ])
      .exec();

    const counts = Object.fromEntries(
      OPEN_STATUSES.map((status) => [status, 0]),
    );
    for (const row of rows) counts[row._id] = row.count;
    return counts;
  }

  private selector(filter: OutboxRowFilter): Record<string, unknown> {
    if ('id' in filter) {
      if (!Types.ObjectId.isValid(filter.id)) {
        throw new Error(`Invalid outbox row id ${JSON.stringify(filter.id)}`);
      }
      return { _id: new Types.ObjectId(filter.id) };
    }
    return { aggregateId: filter.aggregateId };
  }
}

type HeadRow = Pick<Outbox, 'status' | 'nextAttemptAt'>;

/** When a head row is next due; null while it is DEAD (blocked). */
function dueAtOf(row: HeadRow) {
  if (row.status === OutboxStatus.PENDING) return new Date();
  if (row.status === OutboxStatus.FAILED) {
    return row.nextAttemptAt ?? new Date();
  }
  return null;
}

/**
 * The payload as its event's contract has it (proto/events/v1), checked
 * before anything is written: data that does not match, or an event sent to
 * another topic than its contract names, throws in the caller's transaction
 * instead of reaching consumers. An event without a contract passes through.
 */
function contractedPayload(input: OutboxEventInput): Record<string, unknown> {
  const contract = contractFor(input.type);
  if (contract && contract.topic !== input.topic) {
    throw new Error(
      `${input.type} belongs on topic ${contract.topic}, not ${input.topic}`,
    );
  }
  return encodeEventData(input.type, input.data) as Record<string, unknown>;
}
