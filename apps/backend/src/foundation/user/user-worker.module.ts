import { Module } from '@nestjs/common';
import { CacheModule } from '../../infrastructure/cache/cache.module';
import { MessagingModule } from '../../infrastructure/messaging/messaging.module';
import { IdentityModule } from '../identity/identity.module';
import { NotificationModule } from '../notification/notification.module';
import { UserProcessor } from './processors/user.processor';
import { UserProjectionService } from './services/user-projection.service';
import { UserRetentionJob } from './processors/user-retention.job';
import { UserRetentionService } from './services/user-retention.service';
import { USER_MAINTENANCE_QUEUE } from './constants/user-retention.constants';
import { JobsModule } from '../../infrastructure/jobs/jobs.module';
import { TenantDirectoryModule } from '../tenant/tenant-directory.module';
import { UserModule } from './user.module';
import { OnboardingModule } from '../onboarding/onboarding.module';
import { UserDirectoryModule } from '../user-directory/user-directory.module';

/**
 * Consumes user events (search and vectors through the directory, profile
 * cache, welcome email, starting onboarding) and runs the retention job.
 * The onboarding workflow itself runs in OnboardingWorkerModule.
 */
@Module({
  imports: [
    UserModule,
    IdentityModule,
    UserDirectoryModule,
    OnboardingModule,
    NotificationModule,
    TenantDirectoryModule,
    JobsModule.forFeature([USER_MAINTENANCE_QUEUE]),
    CacheModule.forRoot(),
    MessagingModule.forRoot(),
  ],
  providers: [
    UserProcessor,
    UserProjectionService,
    UserRetentionJob,
    UserRetentionService,
  ],
})
export class UserWorkerModule {}
