import type { ConfigService } from '@nestjs/config';

/** Metadata prefix @nestjs/throttler's @Throttle() writes per throttler name. */
const THROTTLER_LIMIT = 'THROTTLER:LIMIT';

/** The throttler every route and RPC is counted against. */
export const DEFAULT_THROTTLER = 'default';

/** One named limit: `limit` hits per `ttlMs` window, per tracker. */
export interface NamedThrottle {
  name: string;
  ttl: number;
  limit: number;
}

/**
 * The named rate limits, read from the validated config. HTTP
 * (ThrottlerModule in the public role) and RPC (the RpcServer's ratelimit
 * interceptor) both take them from here, so one setting governs both
 * transports. `default` applies everywhere; another name applies only where
 * a handler selects it with @Throttle({ <name>: {} }).
 */
export function namedThrottles(config: ConfigService): NamedThrottle[] {
  const ttl = config.getOrThrow<number>('RATE_LIMIT_TTL_MS');
  return [
    {
      name: DEFAULT_THROTTLER,
      ttl,
      limit: config.getOrThrow<number>('RATE_LIMIT_DEFAULT'),
    },
    {
      // Credential endpoints are deliberately much tighter than the global
      // limit; raise it only for load tests and browser E2E, which drive
      // many real sign-ins from one IP.
      name: 'auth',
      ttl,
      limit: config.getOrThrow<number>('RATE_LIMIT_AUTH'),
    },
    {
      // Refresh runs on every page load and token expiry, so it gets its
      // own looser limit instead of the credential one.
      name: 'refresh',
      ttl,
      limit: config.getOrThrow<number>('RATE_LIMIT_REFRESH'),
    },
  ];
}

/** Whether a handler or its class selects the named throttler with @Throttle. */
export function selectsThrottler(
  targets: readonly (object | undefined)[],
  name: string,
): boolean {
  const key = `${THROTTLER_LIMIT}${name}`;
  return targets.some((target) => target && Reflect.hasMetadata(key, target));
}
