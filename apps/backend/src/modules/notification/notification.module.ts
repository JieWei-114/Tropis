import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { JobsModule } from '../../infrastructure/jobs/jobs.module';
import { MailModule } from '../../infrastructure/mail/mail.module';
import { RealtimeModule } from '../../infrastructure/realtime/realtime.module';
import { NOTIFICATION_QUEUE } from './constants/notification.constants';
import { NotificationProcessor } from './processors/notification.processor';
import { NotificationLedgerRepository } from './repositories/notification-ledger.repository';
import {
  NotificationLedger,
  NotificationLedgerSchema,
} from './schemas/notification-ledger.schema';
import { NotificationService } from './services/notification.service';
import { NotificationTemplates } from './services/notification-templates';

/**
 * Notification delivery (mail, in-app push), the notification queue and the
 * ledger of notifications sent under a dedup key. Its
 * job handler runs where a job worker runs (the worker role); producers
 * enqueue through NotificationService.enqueue().
 */
@Module({
  imports: [
    JobsModule.forFeature([NOTIFICATION_QUEUE]),
    MailModule.forRoot(),
    RealtimeModule.forRoot(),
    MongooseModule.forFeature([
      { name: NotificationLedger.name, schema: NotificationLedgerSchema },
    ]),
  ],
  providers: [
    NotificationService,
    NotificationTemplates,
    NotificationProcessor,
    NotificationLedgerRepository,
  ],
  exports: [NotificationService, NotificationTemplates],
})
export class NotificationModule {}
