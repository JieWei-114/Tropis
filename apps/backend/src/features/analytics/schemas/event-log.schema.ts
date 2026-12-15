import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { HydratedDocument } from 'mongoose';
import { ANALYTICS_EVENT_TYPES, type AnalyticsEventType } from '@tropis/shared';
import { indexOptions } from '../../../infrastructure/documents/indexes';
import { tenantScopePlugin } from '../../../infrastructure/documents/tenant-scope';
import { EVENT_LOG_INDEXES } from '../constants/analytics.indexes';

export type EventLogDocument = HydratedDocument<EventLog>;

@Schema({ timestamps: true, versionKey: false })
export class EventLog {
  @Prop({ required: true })
  tenantId: string;

  @Prop({ required: true })
  eventId: string;

  @Prop({
    type: String,
    required: true,
    enum: Object.values(ANALYTICS_EVENT_TYPES),
  })
  eventType: AnalyticsEventType;

  @Prop({ required: true })
  userId: string;

  @Prop({ type: Object, default: {} })
  metadata: Record<string, unknown>;

  @Prop({ required: true })
  timestamp: number;

  /** The CreateEvent request's idempotency key, when the client sent one. */
  @Prop({ type: String })
  idempotencyKey?: string;
}

export const EventLogSchema = SchemaFactory.createForClass(EventLog);
EventLogSchema.plugin(tenantScopePlugin);
// Each index is declared, with the query it serves, in analytics.indexes.ts;
// the Mongo migrations build them (migrations-mongo/0004-event-log-indexes.ts).
for (const spec of EVENT_LOG_INDEXES) {
  EventLogSchema.index({ ...spec.key }, indexOptions(spec));
}
