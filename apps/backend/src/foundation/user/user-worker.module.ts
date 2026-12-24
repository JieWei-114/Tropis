import { Module } from '@nestjs/common';
import { CacheModule } from '../../infrastructure/cache/cache.module';
import { MessagingModule } from '../../infrastructure/messaging/messaging.module';
import { ObjectsModule } from '../../infrastructure/objects/objects.module';
import { IdentityModule } from '../identity/identity.module';
import { NotificationModule } from '../notification/notification.module';
import { UserProcessor } from './processors/user.processor';
import { UserProjectionService } from './services/user-projection.service';
import { UserAvatarService } from './services/user-avatar.service';
import { UserRetentionJob } from './processors/user-retention.job';
import { UserRetentionService } from './services/user-retention.service';
import { USER_MAINTENANCE_QUEUE } from './constants/user-retention.constants';
import { JobsModule } from '../../infrastructure/jobs/jobs.module';
import { TenantDirectoryModule } from '../tenant/tenant-directory.module';
import { UserRebuildJob } from './processors/user-rebuild.job';
import { LockModule } from '../../infrastructure/lock/lock.module';
import { UserRebuildModule } from './user-rebuild.module';
import { UserModule } from './user.module';
import { OnboardingModule } from '../onboarding/onboarding.module';
import { UserDirectoryModule } from '../user-directory/user-directory.module';

/**
 * Consumes user events (search and vectors through the directory, profile
 * cache, welcome email, starting onboarding, removing an erased user's
 * pictures) and runs the retention and rebuild jobs.
 * The onboarding workflow itself runs in OnboardingWorkerModule.
 */
@Module({
  imports: [
    UserModule,
    UserRebuildModule,
    LockModule.forRoot(),
    IdentityModule,
    UserDirectoryModule,
    OnboardingModule,
    NotificationModule,
    TenantDirectoryModule,
    JobsModule.forFeature([USER_MAINTENANCE_QUEUE]),
    CacheModule.forRoot(),
    ObjectsModule.forRoot(),
    MessagingModule.forRoot(),
  ],
  providers: [
    UserProcessor,
    UserProjectionService,
    UserAvatarService,
    UserRetentionJob,
    UserRebuildJob,
    UserRetentionService,
  ],
})
export class UserWorkerModule {}
