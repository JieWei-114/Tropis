import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { HydratedDocument } from 'mongoose';
import { indexOptions } from '../../../infrastructure/documents/indexes';
import { tenantScopePlugin } from '../../../infrastructure/documents/tenant-scope';
import { NOTIFICATION_LEDGER_INDEXES } from '../constants/notification.indexes';

/**
 * One row per notification sent under a dedup key (`welcome-<userId>`):
 * the job checks it before sending and writes it after, so a replayed job
 * (a DLQ replay, a redelivered event whose job id BullMQ no longer holds)
 * does not send a second time. A crash between the send and the write
 * sends again: at least once, never silently lost.
 */
@Schema({ collection: 'notification_ledger', versionKey: false })
export class NotificationLedger {
  @Prop({ required: true })
  tenantId: string;

  @Prop({ required: true })
  key: string;

  @Prop({ type: Date, required: true })
  sentAt: Date;

  /** MongoDB deletes the row then (NOTIFICATION_LEDGER_RETENTION_DAYS). */
  @Prop({ type: Date, required: true })
  expireAt: Date;
}

export type NotificationLedgerDocument = HydratedDocument<NotificationLedger>;
export const NotificationLedgerSchema =
  SchemaFactory.createForClass(NotificationLedger);
NotificationLedgerSchema.plugin(tenantScopePlugin);
for (const spec of NOTIFICATION_LEDGER_INDEXES) {
  NotificationLedgerSchema.index({ ...spec.key }, indexOptions(spec));
}
