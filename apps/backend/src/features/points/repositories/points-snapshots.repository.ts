import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { assertIndexes } from '../../../infrastructure/documents/indexes';
import { TenantScopedRepository } from '../../../infrastructure/documents/tenant-scope';
import type { TenantId } from '../../../kernel/keyspace';
import { POINTS_SNAPSHOTS_SEQ_INDEX } from '../constants/points.indexes';
import {
  POINTS_STATE_VERSION,
  type PointsAccount,
} from '../domain/points-account';
import { PointsSnapshotDoc } from '../schemas/points.schema';

@Injectable()
export class PointsSnapshotsRepository
  extends TenantScopedRepository<PointsSnapshotDoc>
  implements OnModuleInit
{
  constructor(
    @InjectModel(PointsSnapshotDoc.name) model: Model<PointsSnapshotDoc>,
  ) {
    super(model);
  }

  onModuleInit(): Promise<void> {
    return assertIndexes(this.model, [POINTS_SNAPSHOTS_SEQ_INDEX]);
  }

  /** The newest snapshot of the current version, not past entry `upTo`. */
  async latest(
    tenantId: TenantId,
    userId: string,
    upTo = Number.MAX_SAFE_INTEGER,
  ): Promise<PointsAccount | null> {
    const found = await this.findOne(tenantId, {
      userId,
      stateVersion: POINTS_STATE_VERSION,
      seq: { $lte: upTo },
    })
      .sort({ seq: -1 })
      .lean<PointsSnapshotDoc>()
      .exec();
    return found && (found.state as unknown as PointsAccount);
  }

  async save(
    tenantId: TenantId,
    userId: string,
    account: PointsAccount,
  ): Promise<void> {
    await this.insert(tenantId, {
      userId,
      seq: account.seq,
      stateVersion: POINTS_STATE_VERSION,
      state: { ...account },
    });
  }
}
