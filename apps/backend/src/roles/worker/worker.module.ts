import { Module } from '@nestjs/common';
import { AnalyticsWorkerModule } from '../../features/analytics/analytics-worker.module';
import { MembershipGraphWorkerModule } from '../../features/membership-graph/membership-graph-worker.module';
import { PointsWorkerModule } from '../../features/points/points-worker.module';
import { TrackingWorkerModule } from '../../features/tracking/tracking-worker.module';
import { AuditWorkerModule } from '../../common/audit/audit-worker.module';
import { EventHandlersModule } from '../../infrastructure/messaging/event-handlers.module';
import { JobsWorkersModule } from '../../infrastructure/jobs/jobs-workers.module';
import { OutboxRelayModule } from '../../infrastructure/outbox/outbox-relay.module';
import { WorkflowWorkerModule } from '../../infrastructure/workflow/workflow-worker.module';
import { NotificationModule } from '../../foundation/notification/notification.module';
import { UserWorkerModule } from '../../foundation/user/user-worker.module';
import { OnboardingWorkerModule } from '../../foundation/onboarding/onboarding-worker.module';
import { CoreModule } from '../shared/core.module';

/**
 * Worker role: message consumers, the outbox relay, job workers and the
 * workflow workers. No inbound API.
 */
@Module({
  imports: [
    CoreModule,
    EventHandlersModule,
    JobsWorkersModule,
    OutboxRelayModule,
    AuditWorkerModule,
    WorkflowWorkerModule.forRoot(),
    NotificationModule,
    UserWorkerModule,
    OnboardingWorkerModule,

    AnalyticsWorkerModule,
    TrackingWorkerModule,
    MembershipGraphWorkerModule,
    PointsWorkerModule,
  ],
})
export class WorkerModule {}
