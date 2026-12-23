import { Module } from '@nestjs/common';
import { JobsModule } from '../../infrastructure/jobs/jobs.module';
import { MessagingModule } from '../../infrastructure/messaging/messaging.module';
import { OutboxModule } from '../../infrastructure/outbox/outbox.module';
import { RpcModule } from '../../transport/rpc/rpc.module';
import { HealthModule } from '../health/health.module';
import { UserRebuildModule } from '../user/user-rebuild.module';
import { OpsAdminRpcController } from './controllers/ops-admin.rpc.controller';

/** The admin-tier OpsAdminService RPC, served by the admin role. */
@Module({
  imports: [
    OutboxModule.forRoot(),
    JobsModule.forRoot(),
    MessagingModule.forRoot(),
    HealthModule,
    UserRebuildModule,
    RpcModule.forRoot(),
  ],
  providers: [OpsAdminRpcController],
})
export class OpsAdminModule {}
