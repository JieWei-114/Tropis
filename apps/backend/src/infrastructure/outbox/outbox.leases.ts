import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { OutboxLease, type OutboxLeaseDocument } from './outbox.schema';

/** A held lease. Every call is owner-checked: a lost lease answers false. */
export interface AggregateLease {
  renew(ttlMs: number): Promise<boolean>;
  release(): Promise<boolean>;
}

const DUPLICATE_KEY = 11000;

/**
 * One lease per aggregate: the relay publishes an aggregate's rows only while
 * it holds its lease, so any number of relays run at once and each
 * aggregate's events still leave in order.
 *
 * The leases live in the outbox's own database, not behind the LOCK port
 * (Redis): the relay already cannot work without MongoDB, so a second store
 * would only add an outage that stops every event. They are a collection of
 * their own rather than fields of the head, which every business transaction
 * on that aggregate writes: a renewal there would make those transactions
 * conflict and retry.
 *
 * Expiry is judged by the database's clock (`$$NOW`), never a pod's, so a pod
 * whose clock runs ahead cannot take a lease early.
 */
@Injectable()
export class OutboxLeases {
  constructor(
    @InjectModel(OutboxLease.name)
    private readonly leases: Model<OutboxLeaseDocument>,
  ) {}

  /** Takes the aggregate for `ttlMs`; null while another relay holds it. */
  async acquire(
    aggregateId: string,
    ttlMs: number,
  ): Promise<AggregateLease | null> {
    const owner = randomUUID();
    const free = { $lte: [{ $ifNull: ['$until', new Date(0)] }, '$$NOW'] };
    let held: Pick<OutboxLease, 'owner'> | null;
    try {
      // One atomic step: take it when free, else write back what is there.
      held = await this.leases
        .findOneAndUpdate(
          { _id: aggregateId },
          [
            {
              $set: {
                owner: { $cond: [free, owner, '$owner'] },
                until: { $cond: [free, until(ttlMs), '$until'] },
              },
            },
          ],
          { upsert: true, returnDocument: 'after', updatePipeline: true },
        )
        .lean()
        .exec();
    } catch (err) {
      // Two relays inserted the same lease at once: the other one has it.
      if ((err as { code?: unknown }).code === DUPLICATE_KEY) return null;
      throw err;
    }
    if (held?.owner !== owner) return null;
    const mine = { _id: aggregateId, owner };
    return {
      renew: async (nextMs) => {
        const res = await this.leases.updateOne(
          mine,
          [{ $set: { until: until(nextMs) } }],
          { updatePipeline: true },
        );
        return res.matchedCount > 0;
      },
      release: async () => {
        const res = await this.leases.deleteOne(mine);
        return res.deletedCount > 0;
      },
    };
  }
}

function until(ttlMs: number) {
  return { $add: ['$$NOW', ttlMs] };
}
