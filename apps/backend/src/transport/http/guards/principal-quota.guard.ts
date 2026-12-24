import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Principal } from '../../../kernel/auth/token-verifier.port';
import { usageMetrics } from '../../../kernel/observability/usage-metrics';
import {
  RATE_LIMIT,
  type RateLimitPort,
} from '../../../infrastructure/ratelimit/ratelimit.port';
import {
  HTTP_USER_QUOTA_KEY,
  quotaWindowSeconds,
  tenantQuota,
} from '../../pipeline/quotas';
import { RateLimitGate } from '../../pipeline/rate-limit';

/**
 * Counts a signed-in HTTP call per user and per tenant, as the RPC pipeline
 * does. A global guard after JwtAuthGuard, which sets `req.user`. The count
 * per address (ThrottlerBehindProxyGuard) comes before it, but after the
 * middleware that reads the tenant from the token: unlike on RPC, a call over
 * its address limit has cost that check.
 */
@Injectable()
export class PrincipalQuotaGuard implements CanActivate {
  private readonly gate: RateLimitGate;
  private readonly userLimit: number;
  private readonly windowSeconds: number;
  private readonly tenantHit: ReturnType<typeof tenantQuota>;

  constructor(
    @Inject(RATE_LIMIT) rateLimit: RateLimitPort,
    config: ConfigService,
  ) {
    this.gate = new RateLimitGate(rateLimit, 'http');
    this.userLimit = config.getOrThrow<number>('RATE_LIMIT_DEFAULT');
    this.windowSeconds = quotaWindowSeconds(config);
    this.tenantHit = tenantQuota(config);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const { user } = context.switchToHttp().getRequest<{ user?: Principal }>();
    if (!user) return true;
    try {
      await this.gate.check(
        [
          {
            key: HTTP_USER_QUOTA_KEY.forTenant(user.tenantId, user.userId),
            limit: this.userLimit,
            windowSeconds: this.windowSeconds,
          },
        ],
        {},
        this.tenantHit(user.tenantId),
      );
    } catch (err) {
      usageMetrics.tenantRequest(user.tenantId, 'http', 'limited');
      throw err;
    }
    usageMetrics.tenantRequest(user.tenantId, 'http', 'allowed');
    return true;
  }
}
