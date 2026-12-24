import {
  Module,
  type MiddlewareConsumer,
  type NestModule,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuditInterceptor } from '../../common/audit/audit.interceptor';
import { AuditModule } from '../../common/audit/audit.module';
import { JwtAuthGuard } from '../../foundation/auth/guards/jwt-auth.guard';
import { TokenVerifierModule } from '../../foundation/auth/token-verifier.module';
import { RateLimitModule } from '../../infrastructure/ratelimit/ratelimit.module';
import {
  RATE_LIMIT,
  type RateLimitPort,
} from '../../infrastructure/ratelimit/ratelimit.port';
import { TenantMiddleware } from '../../kernel/tenant/tenant.middleware';
import { AuthorizeGuard } from '../../transport/http/authz/authorize.guard';
import { AuthzModule } from '../../transport/http/authz/authz.module';
import { RateLimitThrottlerStorage } from '../../transport/http/guards/ratelimit-throttler.storage';
import { namedThrottles } from '../../transport/http/guards/throttle-limits';
import { PrincipalQuotaGuard } from '../../transport/http/guards/principal-quota.guard';
import { ThrottlerBehindProxyGuard } from '../../transport/http/guards/throttler-behind-proxy.guard';
import { HttpTenantInterceptor } from '../../transport/http/interceptors/http-tenant.interceptor';
import { ClientVersionMiddleware } from '../../transport/http/middleware/client-version.middleware';
import { CorrelationIdMiddleware } from '../../transport/http/middleware/correlation-id.middleware';

/**
 * What every HTTP request passes on the way in, for each role that serves
 * HTTP: trace id and tenant, rate limit, authentication, authorization,
 * audit. In one module so a role cannot open an HTTP port without them.
 */
@Module({
  imports: [
    RateLimitModule.forRoot(),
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
    TokenVerifierModule,
    AuthzModule,
    AuditModule,
  ],
  providers: [
    // Global rate limiting — proxy-aware (reads X-Forwarded-For via req.ips)
    { provide: APP_GUARD, useClass: ThrottlerBehindProxyGuard },
    // HTTP routes are authenticated by default; @Public() is the explicit
    // opt-out, so a new controller is never published by accident.
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    // Per user and per tenant, now that the JWT guard set req.user.
    { provide: APP_GUARD, useClass: PrincipalQuotaGuard },
    // @Authorize on HTTP routes, after the JWT guard set req.user.
    { provide: APP_GUARD, useExisting: AuthorizeGuard },
    // Audit entries for @Audited routes.
    { provide: APP_INTERCEPTOR, useExisting: AuditInterceptor },
    // Binds TenantContext around every HTTP handler; RPC calls are bound by
    // the RpcServer's own tenant interceptor.
    { provide: APP_INTERCEPTOR, useClass: HttpTenantInterceptor },
  ],
})
export class HttpEdgeModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(CorrelationIdMiddleware, ClientVersionMiddleware, TenantMiddleware)
      .forRoutes('*path');
  }
}
