import { Module, type DynamicModule, type Type } from '@nestjs/common';
import { AnalyticsWorkerModule } from '../../features/analytics/analytics-worker.module';
import { MembershipGraphRebuildModule } from '../../features/membership-graph/membership-graph-rebuild.module';
import { MembershipGraphWorkerModule } from '../../features/membership-graph/membership-graph-worker.module';
import { MetricsExportWorkerModule } from '../../features/metrics-export/metrics-export-worker.module';
import { PointsWorkerModule } from '../../features/points/points-worker.module';
import { TrackingWorkerModule } from '../../features/tracking/tracking-worker.module';
import { AuditWorkerModule } from '../../common/audit/audit-worker.module';
import { EventHandlersModule } from '../../infrastructure/messaging/event-handlers.module';
import { JobsWorkersModule } from '../../infrastructure/jobs/jobs-workers.module';
import { OutboxRelayModule } from '../../infrastructure/outbox/outbox-relay.module';
import { OutboxSweepModule } from '../../infrastructure/outbox/outbox-sweep.module';
import { WorkflowModule } from '../../infrastructure/workflow/workflow.module';
import { WorkflowWorkerModule } from '../../infrastructure/workflow/workflow-worker.module';
import {
  WORKER_PROFILES,
  type WorkerProfile,
} from '../../kernel/observability/service-info';
import { NotificationModule } from '../../foundation/notification/notification.module';
import { UserJobsModule } from '../../foundation/user/user-jobs.module';
import { TenantWorkerModule } from '../../foundation/tenant/tenant-worker.module';
import { UserWorkerModule } from '../../foundation/user/user-worker.module';
import { OnboardingWorkerModule } from '../../foundation/onboarding/onboarding-worker.module';
import { CoreModule } from '../shared/core.module';

/** What each profile runs: the module that starts its handlers, and theirs. */
const PROFILE_MODULES: Record<
  WorkerProfile,
  () => (Type<unknown> | DynamicModule)[]
> = {
  relay: () => [OutboxRelayModule],
  events: () => [
    EventHandlersModule,
    AuditWorkerModule,
    TenantWorkerModule,
    UserWorkerModule,

    AnalyticsWorkerModule,
    TrackingWorkerModule,
    MembershipGraphWorkerModule,
    PointsWorkerModule,
  ],
  jobs: () => [
    JobsWorkersModule,
    OutboxSweepModule,
    NotificationModule,
    UserJobsModule,

    MembershipGraphRebuildModule,
    MetricsExportWorkerModule,
  ],
  workflows: () => [
    WorkflowWorkerModule.forRoot(),
    WorkflowModule.forRoot(),
    OnboardingWorkerModule,
  ],
};

/**
 * Worker role: message consumers, the outbox relay, job workers and the
 * workflow workers. No inbound API.
 *
 * One process runs all four, or one of them (WORKER_PROFILE): they wait for
 * different things, so in a cluster each scales on its own queue and a busy
 * consumer cannot hold up the relay or the mail (docs/architecture.md#worker-profiles).
 */
@Module({})
export class WorkerModule {
  static forProfile(profile?: WorkerProfile): DynamicModule {
    const profiles = profile ? [profile] : WORKER_PROFILES;
    return {
      module: WorkerModule,
      imports: [CoreModule, ...profiles.flatMap((p) => PROFILE_MODULES[p]())],
    };
  }
}
