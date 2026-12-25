import { Module } from '@nestjs/common';
import { CacheModule } from '../../infrastructure/cache/cache.module';
import { MessagingModule } from '../../infrastructure/messaging/messaging.module';
import { FlagsModule } from '../../infrastructure/flags/flags.module';
import { OlapModule } from '../../infrastructure/olap/olap.module';
import { TenantDirectoryModule } from '../../foundation/tenant/tenant-directory.module';
import { TrackingRepository } from './repositories/tracking.repository';
import { TrackingService } from './services/tracking.service';

/**
 * User-behavior tracking (product analytics instrumentation).
 *   Ingest:  REST POST /api/v1/track → broker (direct, no outbox — lossy-tolerant)
 *            (TrackingApiModule, public role)
 *   Sink:    TrackingProcessor → OLAP logs.user_behavior_v2
 *            (TrackingWorkerModule, worker role)
 *   Reads:   RPC TrackingService.GetInsights (TrackingApiModule)
 */
@Module({
  imports: [
    MessagingModule.forRoot(),
    CacheModule.forRoot(),
    FlagsModule.forRoot(),
    OlapModule.forRoot(),
    TenantDirectoryModule,
  ],
  providers: [TrackingService, TrackingRepository],
  exports: [TrackingService, TrackingRepository],
})
export class TrackingModule {}
