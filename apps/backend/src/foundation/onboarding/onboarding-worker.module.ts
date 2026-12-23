import { Module } from '@nestjs/common';
import { RealtimeModule } from '../../infrastructure/realtime/realtime.module';
import { WorkflowWorkerModule } from '../../infrastructure/workflow/workflow-worker.module';
import { NotificationModule } from '../notification/notification.module';
import { UserModule } from '../user/user.module';
import { OnboardingActivities } from './workflows/onboarding.activities';
import { ONBOARDING_WORKER } from './workflows/onboarding.worker';

/**
 * Runs the onboarding workflow and its activities (the follow-up email,
 * through NOTIFIER), for the worker role.
 */
@Module({
  imports: [
    UserModule,
    NotificationModule,
    RealtimeModule.forRoot(),
    WorkflowWorkerModule.forFeature(ONBOARDING_WORKER),
  ],
  // Resolved by class when the worker starts (ONBOARDING_WORKER.activities).
  providers: [OnboardingActivities],
})
export class OnboardingWorkerModule {}
