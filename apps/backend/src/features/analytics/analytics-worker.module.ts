import { Module } from '@nestjs/common';
import { MessagingModule } from '../../infrastructure/messaging/messaging.module';
import { RealtimeModule } from '../../infrastructure/realtime/realtime.module';
import { AnalyticsModule } from './analytics.module';
import { AnalyticsErasureProcessor } from './processors/analytics-erasure.processor';
import { AnalyticsProcessor } from './processors/analytics.processor';
import { AnalyticsLiveFeed } from './services/analytics-live-feed.service';
import { AnalyticsSinkService } from './services/analytics-sink.service';

/** Broker → OLAP sink for analytics events. */
@Module({
  imports: [
    AnalyticsModule,
    MessagingModule.forRoot(),
    RealtimeModule.forRoot(),
  ],
  providers: [
    AnalyticsSinkService,
    AnalyticsLiveFeed,
    AnalyticsProcessor,
    AnalyticsErasureProcessor,
  ],
})
export class AnalyticsWorkerModule {}
