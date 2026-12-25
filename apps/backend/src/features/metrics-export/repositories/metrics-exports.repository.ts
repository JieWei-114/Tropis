import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { assertIndexes } from '../../../infrastructure/documents/indexes';
import { TenantScopedRepository } from '../../../infrastructure/documents/tenant-scope';
import type { TenantId } from '../../../kernel/keyspace';
import { METRICS_EXPORTS_INDEXES } from '../constants/metrics-export.indexes';
import type { IMetricsExport } from '../interfaces/metrics-export.interface';
import { MetricsExportDoc } from '../schemas/metrics-export.schema';

export type NewMetricsExport = Omit<
  IMetricsExport,
  'id' | 'rowCount' | 'finishedAt'
> & { requestId: string };

const toExport = ({ _id, ...doc }: MetricsExportDoc): IMetricsExport => ({
  id: _id.toString(),
  metric: doc.metric,
  firstDay: doc.firstDay,
  lastDay: doc.lastDay,
  status: doc.status,
  rowCount: doc.rowCount,
  createdBy: doc.createdBy,
  createdAt: doc.createdAt,
  finishedAt: doc.finishedAt,
  expireAt: doc.expireAt,
});

@Injectable()
export class MetricsExportsRepository
  extends TenantScopedRepository<MetricsExportDoc>
  implements OnModuleInit
{
  constructor(
    @InjectModel(MetricsExportDoc.name) model: Model<MetricsExportDoc>,
  ) {
    super(model);
  }

  onModuleInit(): Promise<void> {
    return assertIndexes(this.model, METRICS_EXPORTS_INDEXES);
  }

  /** The export of this request: a new one, or the one it already made. */
  async createOnce(
    tenantId: TenantId,
    row: NewMetricsExport,
  ): Promise<IMetricsExport> {
    try {
      await this.insert(tenantId, { ...row });
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err;
    }
    const made = await this.findOne(tenantId, { requestId: row.requestId })
      .lean<MetricsExportDoc>()
      .exec();
    return toExport(made!);
  }

  async findExport(
    tenantId: TenantId,
    id: string,
  ): Promise<IMetricsExport | null> {
    const found = await this.findOne(tenantId, { _id: id })
      .lean<MetricsExportDoc>()
      .exec();
    return found && toExport(found);
  }

  /** Ends a pending export; one that ended already keeps how it did. */
  async finish(
    tenantId: TenantId,
    id: string,
    end: { status: 'ready'; rowCount: number } | { status: 'failed' },
  ): Promise<void> {
    await this.updateOne(
      tenantId,
      { _id: id, status: 'pending' },
      { $set: { ...end, finishedAt: new Date() } },
    ).exec();
  }
}
