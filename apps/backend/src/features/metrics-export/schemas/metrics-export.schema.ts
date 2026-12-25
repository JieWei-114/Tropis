import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { Types } from 'mongoose';
import { indexOptions } from '../../../infrastructure/documents/indexes';
import { tenantScopePlugin } from '../../../infrastructure/documents/tenant-scope';
import type { ExportMetric } from '../constants/metrics-export.constants';
import type { ExportStatus } from '../interfaces/metrics-export.interface';
import {
  METRICS_EXPORTS_COLLECTION,
  METRICS_EXPORTS_INDEXES,
} from '../constants/metrics-export.indexes';

/** One export an admin asked for; its file is in object storage. */
@Schema({ collection: METRICS_EXPORTS_COLLECTION, versionKey: false })
export class MetricsExportDoc {
  _id: Types.ObjectId;

  @Prop({ required: true })
  tenantId: string;

  @Prop({ required: true })
  requestId: string;

  @Prop({ type: String, required: true })
  metric: ExportMetric;

  /** YYYY-MM-DD, both included. */
  @Prop({ required: true })
  firstDay: string;

  @Prop({ required: true })
  lastDay: string;

  @Prop({ type: String, required: true })
  status: ExportStatus;

  @Prop({ type: Number })
  rowCount?: number;

  /** Id of the admin who asked. */
  @Prop({ required: true })
  createdBy: string;

  @Prop({ type: Date, required: true })
  createdAt: Date;

  @Prop({ type: Date })
  finishedAt?: Date;

  @Prop({ type: Date, required: true })
  expireAt: Date;
}

export const MetricsExportSchema =
  SchemaFactory.createForClass(MetricsExportDoc);
MetricsExportSchema.plugin(tenantScopePlugin);
for (const index of METRICS_EXPORTS_INDEXES) {
  MetricsExportSchema.index({ ...index.key }, indexOptions(index));
}
