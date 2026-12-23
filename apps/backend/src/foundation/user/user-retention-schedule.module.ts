import { Module } from '@nestjs/common';
import { JobsModule } from '../../infrastructure/jobs/jobs.module';
import { USER_MAINTENANCE_QUEUE } from './constants/user-retention.constants';
import { UserRetentionSchedule } from './user-retention.schedule';

/** Scheduler role: enqueues the daily deleted-account anonymization. */
@Module({
  imports: [JobsModule.forFeature([USER_MAINTENANCE_QUEUE])],
  providers: [UserRetentionSchedule],
})
export class UserRetentionScheduleModule {}
