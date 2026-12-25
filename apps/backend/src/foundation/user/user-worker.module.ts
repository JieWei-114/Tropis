import { Module } from '@nestjs/common';
import { MessagingModule } from '../../infrastructure/messaging/messaging.module';
import { UserProcessor } from './processors/user.processor';
import { UserProjectionModule } from './user-projection.module';

/**
 * Consumes user events (worker role). The unit's jobs are in UserJobsModule;
 * the onboarding workflow itself runs in OnboardingWorkerModule.
 */
@Module({
  imports: [UserProjectionModule, MessagingModule.forRoot()],
  providers: [UserProcessor],
})
export class UserWorkerModule {}
