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
import { NotifierService } from './services/notifier.service';
import { NOTIFIER } from './interfaces/notifier.port';
import { UserModule } from '../user/user.module';

/**
 * Notification delivery (mail, in-app push), the notification queue and the
 * ledger of notifications sent under a dedup key. Its
 * job handler runs where a job worker runs (the worker role); other modules
 * queue or send its emails through NOTIFIER (interfaces/notifier.port.ts).
 */
@Module({
  imports: [
    JobsModule.forFeature([NOTIFICATION_QUEUE]),
    MailModule.forRoot(),
    RealtimeModule.forRoot(),
    MongooseModule.forFeature([
      { name: NotificationLedger.name, schema: NotificationLedgerSchema },
    ]),
    // The templates read the recipient through UserService.
    UserModule,
  ],
  providers: [
    NotificationService,
    NotificationTemplates,
    NotificationProcessor,
    NotificationLedgerRepository,
    { provide: NOTIFIER, useClass: NotifierService },
  ],
  // Other modules reach notification through NOTIFIER only.
  exports: [NOTIFIER],
})
export class NotificationModule {}
