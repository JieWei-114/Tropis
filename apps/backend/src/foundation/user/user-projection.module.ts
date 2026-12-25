import { Module } from '@nestjs/common';
import { CacheModule } from '../../infrastructure/cache/cache.module';
import { ObjectsModule } from '../../infrastructure/objects/objects.module';
import { NotificationModule } from '../notification/notification.module';
import { OnboardingModule } from '../onboarding/onboarding.module';
import { UserDirectoryModule } from '../user-directory/user-directory.module';
import { UserAvatarService } from './services/user-avatar.service';
import { UserProjectionService } from './services/user-projection.service';
import { UserReadModelsModule } from './user-read-models.module';
import { UserModule } from './user.module';

/**
 * What a user event leads to: search and vectors through the directory, the
 * profile cache, the welcome email, starting onboarding, removing an erased
 * user's pictures. The event consumer applies it (UserWorkerModule), and so
 * does the rebuild job (UserJobsModule).
 */
@Module({
  imports: [
    UserModule,
    UserReadModelsModule,
    UserDirectoryModule,
    OnboardingModule,
    NotificationModule,
    CacheModule.forRoot(),
    ObjectsModule.forRoot(),
  ],
  providers: [UserProjectionService, UserAvatarService],
  exports: [UserProjectionService],
})
export class UserProjectionModule {}
