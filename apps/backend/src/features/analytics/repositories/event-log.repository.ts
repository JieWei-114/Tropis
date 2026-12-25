import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { TenantId } from '../../../kernel/keyspace';
import type { DocumentsTransaction } from '../../../infrastructure/documents/documents.port';
import { WorkInProgressError } from '../../../infrastructure/capability';
import { assertIndexes } from '../../../infrastructure/documents/indexes';
import { TenantScopedRepository } from '../../../infrastructure/documents/tenant-scope';
import { EVENT_LOG_REQUIRED_INDEXES } from '../constants/analytics.indexes';
import { EventLog, EventLogDocument } from '../schemas/event-log.schema';

/** Events read by one delete, so that it ends far inside the socket timeout. */
export const ERASE_STEP = 5_000;

/** Below MESSAGING_HANDLER_TIMEOUT_MS, with room for the step under way. */
const ERASE_BUDGET_MS = 8_000;

/** How long an erasure may go on where it stopped, well above the wait between two tries. */
const ERASE_RESUME_MS = 5 * 60_000;

@Injectable()
export class EventLogRepository
  extends TenantScopedRepository<EventLog>
  implements OnModuleInit
{
  /** Erasures not finished: the user's events from this time on are gone. */
  private readonly erasedFrom = new Map<
    string,
    { timestamp: number; at: number }
  >();

  constructor(@InjectModel(EventLog.name) model: Model<EventLog>) {
    super(model);
  }

  /** Fails boot when the index that keeps CreateEvent idempotent is missing. */
  onModuleInit(): Promise<void> {
    return assertIndexes(this.model, EVENT_LOG_REQUIRED_INDEXES);
  }

  create(
    tenantId: TenantId,
    data: Partial<EventLog>,
    tx?: DocumentsTransaction,
  ): Promise<EventLogDocument> {
    return this.insert(tenantId, data, tx);
  }

  /** The event a CreateEvent request with this idempotency key recorded. */
  findByIdempotencyKey(
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<EventLogDocument | null> {
    return this.findOne(tenantId, { idempotencyKey }).exec();
  }

  /** Newest events of one tenant. */
  findAll(tenantId: TenantId, limit = 50): Promise<EventLogDocument[]> {
    return this.find(tenantId).sort({ timestamp: -1 }).limit(limit).exec();
  }

  /**
   * Deletes the events recorded about a user. Reads the tenant's whole log: an
   * erasure is rare and runs in the background, and an index for it would cost
   * every recorded event a write. So it goes in steps, back in time along
   * EVENT_LOG_RECENT_INDEX, and throws WorkInProgressError after `budgetMs`:
   * the next call goes on where this one stopped (from the start again in
   * another process).
   */
  async eraseUser(
    tenantId: TenantId,
    userId: string,
    budgetMs = ERASE_BUDGET_MS,
  ): Promise<void> {
    const key = `${tenantId}/${userId}`;
    const until = Date.now() + budgetMs;
    // One left long ago was finished by another process: what this erasure is
    // about may be newer than where it stopped.
    const left = this.erasedFrom.get(key);
    if (left && Date.now() - left.at > ERASE_RESUME_MS) {
      this.erasedFrom.delete(key);
    }
    for (;;) {
      const before = { $lt: this.erasedFrom.get(key)?.timestamp ?? Infinity };
      const [oldest] = await this.find(tenantId, { timestamp: before })
        .sort({ timestamp: -1 })
        .skip(ERASE_STEP - 1)
        .limit(1)
        .select({ timestamp: 1, _id: 0 })
        .lean<Pick<EventLog, 'timestamp'>[]>()
        .exec();
      await this.deleteMany(tenantId, {
        userId,
        timestamp: { ...before, ...(oldest && { $gte: oldest.timestamp }) },
      }).exec();
      if (!oldest) {
        this.erasedFrom.delete(key);
        return;
      }
      this.erasedFrom.set(key, { timestamp: oldest.timestamp, at: Date.now() });
      if (Date.now() >= until) {
        throw new WorkInProgressError("The tenant's event log is not read yet");
      }
    }
  }

  countAll(tenantId: TenantId): Promise<number> {
    return this.countDocuments(tenantId).exec();
  }
}
