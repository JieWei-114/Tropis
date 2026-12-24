import { Module } from '@nestjs/common';
import { JobsModule } from '../../infrastructure/jobs/jobs.module';
import { LockModule } from '../../infrastructure/lock/lock.module';
import { TenantDirectoryModule } from '../tenant/tenant-directory.module';
import { USER_MAINTENANCE_QUEUE } from './constants/user-retention.constants';
import { UserRebuildJob } from './processors/user-rebuild.job';
import { UserRetentionJob } from './processors/user-retention.job';
import { UserRetentionService } from './services/user-retention.service';
import { UserProjectionModule } from './user-projection.module';
import { UserRebuildModule } from './user-rebuild.module';
import { UserModule } from './user.module';

/** The retention and rebuild jobs (worker role). */
@Module({
  imports: [
    UserModule,
    UserProjectionModule,
    UserRebuildModule,
    TenantDirectoryModule,
    LockModule.forRoot(),
    JobsModule.forFeature([USER_MAINTENANCE_QUEUE]),
  ],
  providers: [UserRetentionJob, UserRebuildJob, UserRetentionService],
})
export class UserJobsModule {}
