import { Module } from '@nestjs/common';
import { makeCounterProvider } from '@willsoto/nestjs-prometheus';
import { TRACKING_DUPLICATES_METRIC } from './constants/tracking.constants';
import { MessagingModule } from '../../infrastructure/messaging/messaging.module';
import { RealtimeModule } from '../../infrastructure/realtime/realtime.module';
import { TrackingModule } from './tracking.module';
import { TrackingErasureProcessor } from './processors/tracking-erasure.processor';
import { TrackingProcessor } from './processors/tracking.processor';
import { TrackingSinkService } from './services/tracking-sink.service';

/** Broker → OLAP sink for tracking events. */
@Module({
  imports: [
    TrackingModule,
    MessagingModule.forRoot(),
    RealtimeModule.forRoot(),
  ],
  providers: [
    TrackingSinkService,
    TrackingProcessor,
    TrackingErasureProcessor,
    makeCounterProvider({
      name: TRACKING_DUPLICATES_METRIC,
      help: 'Tracking events the consumer skipped because they were already written',
    }),
  ],
})
export class TrackingWorkerModule {}
