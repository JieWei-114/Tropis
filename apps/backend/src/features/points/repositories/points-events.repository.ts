import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { assertIndexes } from '../../../infrastructure/documents/indexes';
import { TenantScopedRepository } from '../../../infrastructure/documents/tenant-scope';
import type { TenantId } from '../../../kernel/keyspace';
import {
  POINTS_EVENTS_REQUEST_INDEX,
  POINTS_EVENTS_SEQ_INDEX,
} from '../constants/points.indexes';
import { PointsEventDoc } from '../schemas/points.schema';

/** The entries. It can add one and read them; there is no way to change one. */
@Injectable()
export class PointsEventsRepository
  extends TenantScopedRepository<PointsEventDoc>
  implements OnModuleInit
{
  constructor(@InjectModel(PointsEventDoc.name) model: Model<PointsEventDoc>) {
    super(model);
  }

  onModuleInit(): Promise<void> {
    return assertIndexes(this.model, [
      POINTS_EVENTS_SEQ_INDEX,
      POINTS_EVENTS_REQUEST_INDEX,
    ]);
  }

  /**
   * False when somebody else took the number, or the request was made
   * already: nothing was written, and the caller looks again.
   */
  async append(
    tenantId: TenantId,
    event: Omit<PointsEventDoc, 'tenantId'>,
  ): Promise<boolean> {
    try {
      await this.insert(tenantId, event);
      return true;
    } catch (err) {
      if ((err as { code?: number }).code === 11000) return false;
      throw err;
    }
  }

  /** Entries `from` to `to`, both included, in order. */
  range(
    tenantId: TenantId,
    userId: string,
    from: number,
    to = Number.MAX_SAFE_INTEGER,
  ): Promise<PointsEventDoc[]> {
    return this.find(tenantId, { userId, seq: { $gte: from, $lte: to } })
      .sort({ seq: 1 })
      .lean<PointsEventDoc[]>()
      .exec();
  }

  findByRequest(
    tenantId: TenantId,
    userId: string,
    requestId: string,
  ): Promise<PointsEventDoc | null> {
    return this.findOne(tenantId, { userId, requestId })
      .lean<PointsEventDoc>()
      .exec();
  }

  /** The number of the last entry made up to `at`; 0 when there is none. */
  async lastSeqAt(
    tenantId: TenantId,
    userId: string,
    at: Date,
  ): Promise<number> {
    // Times never go back along the numbers, so this walks the index from the
    // newest entry and stops at the first one that is old enough.
    const last = await this.findOne(tenantId, { userId, at: { $lte: at } })
      .sort({ seq: -1 })
      .lean<PointsEventDoc>()
      .exec();
    return last?.seq ?? 0;
  }
}
