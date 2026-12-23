import { Module } from '@nestjs/common';
import { AnalyticsApiModule } from '../../features/analytics/analytics-api.module';
import { TrackingApiModule } from '../../features/tracking/tracking-api.module';
import { AuthApiModule } from '../../foundation/auth/auth-api.module';
import { HealthApiModule } from '../../foundation/health/health-api.module';
import { HealthRpcModule } from '../../foundation/health/health-rpc.module';
import { UserApiModule } from '../../foundation/user/user-api.module';
import { RpcModule } from '../../transport/rpc/rpc.module';
import { CoreModule } from '../shared/core.module';
import { HttpEdgeModule } from '../shared/http-edge.module';

/**
 * Public role: the HTTP API (REST exceptions) and the public RPC listener.
 * No consumers, workers or schedules, and no long-lived client connections:
 * those are the realtime role's.
 */
@Module({
  imports: [
    CoreModule,
    HttpEdgeModule,
    RpcModule.forRoot(),
    HealthRpcModule,

    AuthApiModule,
    HealthApiModule,
    UserApiModule,

    AnalyticsApiModule,
    TrackingApiModule,
  ],
})
export class PublicModule {}
