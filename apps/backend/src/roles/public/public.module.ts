import { Module, MiddlewareConsumer, NestModule } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import { ThrottlerBehindProxyGuard } from '../../transport/http/guards/throttler-behind-proxy.guard';
import { RateLimitThrottlerStorage } from '../../transport/http/guards/ratelimit-throttler.storage';
import { namedThrottles } from '../../transport/http/guards/throttle-limits';
import {
  RATE_LIMIT,
  type RateLimitPort,
} from '../../infrastructure/ratelimit/ratelimit.port';
import { AuditInterceptor } from '../../common/audit/audit.interceptor';
import { AuditModule } from '../../common/audit/audit.module';
import { AuthorizeGuard } from '../../transport/http/authz/authorize.guard';
import { AuthzModule } from '../../transport/http/authz/authz.module';
import { CorrelationIdMiddleware } from '../../transport/http/middleware/correlation-id.middleware';
import { HttpTenantInterceptor } from '../../transport/http/interceptors/http-tenant.interceptor';
import { TenantMiddleware } from '../../kernel/tenant/tenant.middleware';
import { AnalyticsApiModule } from '../../features/analytics/analytics-api.module';
import { TrackingApiModule } from '../../features/tracking/tracking-api.module';
import { JobsDashboardModule } from '../../infrastructure/jobs/jobs-dashboard.module';
import { RateLimitModule } from '../../infrastructure/ratelimit/ratelimit.module';
import { RpcModule } from '../../transport/rpc/rpc.module';
import { ApiKeysApiModule } from '../../foundation/api-keys/api-keys-api.module';
import { AuthApiModule } from '../../foundation/auth/auth-api.module';
import { JwtAuthGuard } from '../../foundation/auth/guards/jwt-auth.guard';
import { HealthApiModule } from '../../foundation/health/health-api.module';
import { HealthRpcModule } from '../../foundation/health/health-rpc.module';
import { UserApiModule } from '../../foundation/user/user-api.module';
import { OnboardingApiModule } from '../../foundation/onboarding/onboarding-api.module';
import { WebsocketModule } from '../../transport/realtime/websocket.module';
import { CoreModule } from '../shared/core.module';

/**
 * Public role: the HTTP API (REST exceptions), the public RPC listener and
 * the WebSocket gateway. No consumers, workers or schedules.
 */
@Module({
  imports: [
    CoreModule,

    // Named throttlers, resolved through ConfigService so the limits are
    // environment-tunable. The decorators reference a NAME only: a decorator
    // runs at class-definition time, so putting process.env reads in
    // @Throttle() would silently bypass the validated config.
    ThrottlerModule.forRootAsync({
      imports: [RateLimitModule.forRoot()],
      inject: [ConfigService, RATE_LIMIT],
      useFactory: (config: ConfigService, rateLimit: RateLimitPort) => ({
        // Counted in the shared ratelimit store, so limits hold across replicas.
        storage: new RateLimitThrottlerStorage(rateLimit),
        // `default` everywhere; `auth` and `refresh` only on the routes
        // that select them with @Throttle({ auth: {} }) / ({ refresh: {} })
        // (ThrottlerBehindProxyGuard). RPC applies the same limits.
        throttlers: namedThrottles(config),
      }),
    }),

    RpcModule.forRoot(),
    AuthzModule,
    AuditModule,
    HealthRpcModule,
    WebsocketModule,
    JobsDashboardModule,

    AuthApiModule,
    ApiKeysApiModule,
    HealthApiModule,
    UserApiModule,
    OnboardingApiModule,

    AnalyticsApiModule,
    TrackingApiModule,
  ],
  providers: [
    // Global rate limiting — proxy-aware (reads X-Forwarded-For via req.ips)
    { provide: APP_GUARD, useClass: ThrottlerBehindProxyGuard },
    // HTTP routes are authenticated by default; @Public() is the explicit
    // opt-out, so a new controller is never published by accident.
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    // @Authorize on HTTP routes, after the JWT guard set req.user.
    { provide: APP_GUARD, useExisting: AuthorizeGuard },
    // Audit entries for @Audited routes.
    { provide: APP_INTERCEPTOR, useExisting: AuditInterceptor },
    // Binds TenantContext around every HTTP handler; RPC calls are bound by
    // the RpcServer's own tenant interceptor.
    { provide: APP_INTERCEPTOR, useClass: HttpTenantInterceptor },
  ],
})
export class PublicModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(CorrelationIdMiddleware, TenantMiddleware)
      .forRoutes('*path');
  }
}
