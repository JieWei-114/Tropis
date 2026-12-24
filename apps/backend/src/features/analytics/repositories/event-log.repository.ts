import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { TenantId } from '../../../kernel/keyspace';
import type { DocumentsTransaction } from '../../../infrastructure/documents/documents.port';
import { assertIndexes } from '../../../infrastructure/documents/indexes';
import { TenantScopedRepository } from '../../../infrastructure/documents/tenant-scope';
import { EVENT_LOG_REQUIRED_INDEXES } from '../constants/analytics.indexes';
import { EventLog, EventLogDocument } from '../schemas/event-log.schema';

@Injectable()
export class EventLogRepository
  extends TenantScopedRepository<EventLog>
  implements OnModuleInit
{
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
   * every recorded event a write.
   */
  async eraseUser(tenantId: TenantId, userId: string): Promise<void> {
    await this.deleteMany(tenantId, { userId }).exec();
  }

  countAll(tenantId: TenantId): Promise<number> {
    return this.countDocuments(tenantId).exec();
  }
}
