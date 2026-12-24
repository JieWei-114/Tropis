import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { indexOptions } from '../../../infrastructure/documents/indexes';
import { tenantScopePlugin } from '../../../infrastructure/documents/tenant-scope';
import {
  POINTS_EVENTS_COLLECTION,
  POINTS_EVENTS_REQUEST_INDEX,
  POINTS_EVENTS_SEQ_INDEX,
  POINTS_KEYS_COLLECTION,
  POINTS_KEYS_USER_INDEX,
  POINTS_SNAPSHOTS_COLLECTION,
  POINTS_SNAPSHOTS_SEQ_INDEX,
} from '../constants/points.indexes';

/** One entry of a person's ledger. Inserted, and never updated or deleted. */
@Schema({ collection: POINTS_EVENTS_COLLECTION, versionKey: false })
export class PointsEventDoc {
  @Prop({ required: true })
  tenantId: string;

  @Prop({ required: true })
  userId: string;

  /** 1, 2, 3, … without a gap, per person. */
  @Prop({ type: Number, required: true })
  seq: number;

  @Prop({ type: Date, required: true })
  at: Date;

  @Prop({ type: String, required: true })
  type: string;

  /** Format of `data` (domain/points-events.ts, upcast). */
  @Prop({ type: Number, required: true })
  version: number;

  @Prop({ type: Object, required: true })
  data: Record<string, unknown>;

  /** Free text about the person, encrypted with their key (PointsKeyDoc). */
  @Prop({ type: String })
  sealedNote?: string;

  /** Id of the admin who made it. */
  @Prop({ required: true })
  actorId: string;

  @Prop({ required: true })
  requestId: string;
}

/** An account as it was after entry `seq`: a cache that never goes stale. */
@Schema({ collection: POINTS_SNAPSHOTS_COLLECTION, versionKey: false })
export class PointsSnapshotDoc {
  @Prop({ required: true })
  tenantId: string;

  @Prop({ required: true })
  userId: string;

  @Prop({ type: Number, required: true })
  seq: number;

  @Prop({ type: Number, required: true })
  stateVersion: number;

  @Prop({ type: Object, required: true })
  state: Record<string, unknown>;
}

/** The key that person's notes are encrypted with, wrapped (DATA_KEYS). */
@Schema({ collection: POINTS_KEYS_COLLECTION, versionKey: false })
export class PointsKeyDoc {
  @Prop({ required: true })
  tenantId: string;

  @Prop({ required: true })
  userId: string;

  /** Absent once the person was erased. */
  @Prop({ type: String })
  wrapped?: string;

  @Prop({ type: Date })
  erasedAt?: Date;
}

export const PointsEventSchema = SchemaFactory.createForClass(PointsEventDoc);
export const PointsSnapshotSchema =
  SchemaFactory.createForClass(PointsSnapshotDoc);
export const PointsKeySchema = SchemaFactory.createForClass(PointsKeyDoc);

PointsEventSchema.plugin(tenantScopePlugin);
PointsSnapshotSchema.plugin(tenantScopePlugin);
PointsKeySchema.plugin(tenantScopePlugin);

for (const index of [POINTS_EVENTS_SEQ_INDEX, POINTS_EVENTS_REQUEST_INDEX]) {
  PointsEventSchema.index({ ...index.key }, indexOptions(index));
}
PointsSnapshotSchema.index(
  { ...POINTS_SNAPSHOTS_SEQ_INDEX.key },
  indexOptions(POINTS_SNAPSHOTS_SEQ_INDEX),
);
PointsKeySchema.index(
  { ...POINTS_KEYS_USER_INDEX.key },
  indexOptions(POINTS_KEYS_USER_INDEX),
);
