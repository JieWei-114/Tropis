import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { assertIndexes } from '../../../infrastructure/documents/indexes';
import { TenantScopedRepository } from '../../../infrastructure/documents/tenant-scope';
import type { TenantId } from '../../../kernel/keyspace';
import { POINTS_KEYS_USER_INDEX } from '../constants/points.indexes';
import { PointsKeyDoc } from '../schemas/points.schema';

@Injectable()
export class PointsKeysRepository
  extends TenantScopedRepository<PointsKeyDoc>
  implements OnModuleInit
{
  constructor(@InjectModel(PointsKeyDoc.name) model: Model<PointsKeyDoc>) {
    super(model);
  }

  onModuleInit(): Promise<void> {
    return assertIndexes(this.model, [POINTS_KEYS_USER_INDEX]);
  }

  findKey(tenantId: TenantId, userId: string): Promise<PointsKeyDoc | null> {
    return this.findOne(tenantId, { userId }).lean<PointsKeyDoc>().exec();
  }

  /** Keeps `wrapped` unless there is a key already; the one that is kept. */
  async keep(
    tenantId: TenantId,
    userId: string,
    wrapped: string,
  ): Promise<PointsKeyDoc> {
    try {
      await this.insert(tenantId, { userId, wrapped });
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err;
    }
    return (await this.findKey(tenantId, userId))!;
  }

  /** Only in place of the wrapping it was made from, and never after an erasure. */
  async rewrap(
    tenantId: TenantId,
    userId: string,
    from: string,
    to: string,
  ): Promise<void> {
    await this.updateOne(
      tenantId,
      { userId, wrapped: from },
      { $set: { wrapped: to } },
    ).exec();
  }

  /**
   * Destroys the person's key; true when there was one. The record stays, and is
   * made for a person without a key: a first note written at the same moment
   * then finds it (keep) instead of making a key nobody would destroy.
   */
  async destroy(tenantId: TenantId, userId: string): Promise<boolean> {
    const { modifiedCount } = await this.updateOne(
      tenantId,
      { userId },
      // $min: a redelivery keeps the first date.
      { $unset: { wrapped: 1 }, $min: { erasedAt: new Date() } },
      { upsert: true },
    ).exec();
    return modifiedCount === 1;
  }
}
