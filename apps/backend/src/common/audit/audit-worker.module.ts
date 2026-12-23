import { Module } from '@nestjs/common';
import { MessagingModule } from '../../infrastructure/messaging/messaging.module';
import { OlapModule } from '../../infrastructure/olap/olap.module';
import { AuditProcessor } from './audit.processor';

/** Worker role: the recorded entries on their way to ClickHouse. */
@Module({
  imports: [MessagingModule.forRoot(), OlapModule.forRoot()],
  providers: [AuditProcessor],
})
export class AuditWorkerModule {}
