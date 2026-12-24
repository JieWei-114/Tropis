import { Module } from '@nestjs/common';
import { JobsModule } from '../../infrastructure/jobs/jobs.module';
import { TenantDirectoryModule } from '../tenant/tenant-directory.module';
import { PROJECTION_REBUILD_QUEUE } from './constants/user-rebuild.constants';
import { UserReadModels } from './services/user-read-models.service';
import { UserRebuildService } from './services/user-rebuild.service';

/**
 * Queuing rebuilds: the operator API (admin role) and the job itself (worker),
 * with the read models other units register for it.
 */
@Module({
  imports: [
    TenantDirectoryModule,
    JobsModule.forFeature([PROJECTION_REBUILD_QUEUE]),
  ],
  providers: [UserRebuildService, UserReadModels],
  exports: [UserRebuildService, UserReadModels],
})
export class UserRebuildModule {}
