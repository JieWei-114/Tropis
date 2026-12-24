import { Module } from '@nestjs/common';
import { MessagingModule } from '../../infrastructure/messaging/messaging.module';
import { PointsKeysModule } from './points-keys.module';
import { PointsErasureProcessor } from './processors/points-erasure.processor';
import { PointsErasureService } from './services/points-erasure.service';

/** Forgets erased people (worker role). */
@Module({
  imports: [PointsKeysModule, MessagingModule.forRoot()],
  providers: [PointsErasureService, PointsErasureProcessor],
})
export class PointsWorkerModule {}
