import { Module } from '@nestjs/common';
import { MessagingModule } from '../../infrastructure/messaging/messaging.module';
import { RealtimeModule } from '../../infrastructure/realtime/realtime.module';
import { TenantProcessor } from './processors/tenant.processor';
import { TenantDirectoryModule } from './tenant-directory.module';

/** Consumes the tenant events (worker role). */
@Module({
  imports: [
    TenantDirectoryModule,
    MessagingModule.forRoot(),
    RealtimeModule.forRoot(),
  ],
  providers: [TenantProcessor],
})
export class TenantWorkerModule {}
