import { Module } from '@nestjs/common';
import { JobsDashboardModule } from '../../infrastructure/jobs/jobs-dashboard.module';
import { AdminModule } from '../admin/admin.module';
import { InternalModule } from '../internal/internal.module';
import { PublicModule } from '../public/public.module';
import { RealtimeRoleModule } from '../realtime/realtime.module';
import { SchedulerModule } from '../scheduler/scheduler.module';
import { WorkerModule } from '../worker/worker.module';

/**
 * The `all` role: every role in one process, for local development and the
 * e2e suite. Deployments run each role from its own entry point
 * (src/roles/<role>/main.ts).
 */
@Module({
  imports: [
    PublicModule,
    AdminModule,
    InternalModule,
    RealtimeRoleModule,
    WorkerModule.forProfile(),
    SchedulerModule,
    // Not part of any deployed role: it has no login of its own.
    JobsDashboardModule,
  ],
})
export class AllModule {}
