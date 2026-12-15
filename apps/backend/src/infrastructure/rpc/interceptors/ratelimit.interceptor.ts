import type { DescMethod } from '@bufbuild/protobuf';
import type { Interceptor } from '@connectrpc/connect';
import { AppError } from '../../../common/errors';
import { defineKey } from '../../../common/keyspace';
import { createLogger } from '../../../common/observability/logger';
import type {
  RateLimitPort,
  RateLimitResult,
} from '../../ratelimit/ratelimit.port';
import { clientAddress, RPC_CREDENTIALS } from '../rpc-authz.service';

/** RPC rate-limit counters: global('ip', name, address) and forTenant(tenant, 'user', name, userId). */
export const RPC_THROTTLE_KEY = defineKey({
  capability: 'ratelimit',
  module: 'rpc',
  name: 'throttle',
  version: 'v1',
});

/** One named limit applied to a method (common/guards/throttle-limits.ts). */
export interface RpcThrottle {
  name: string;
  limit: number;
  windowSeconds: number;
}

const logger = createLogger('rpc');

/**
 * Rate-limits the public RPC listener with the same named limits as HTTP:
 * `default` on every method, plus each limit the handler selects with
 * @Throttle({ <name>: {} }). Every call is counted per client address;
 * a call with a verified token is also counted per user, so neither many
 * accounts behind one address nor one account spread over many addresses
 * escapes a limit. Methods with no throttles (health, reflection) are not
 * counted. Runs after authentication, which needs no store for an
 * anonymous call, so the principal is known.
 *
 * A rejected call answers RATE_LIMITED (ResourceExhausted) with
 * `retryAfterSeconds` in its ErrorInfo; the access log records it at warn.
 * When the store is unavailable calls
 * are let through, as on HTTP: an unreachable store must not take the API
 * down. That is logged once per outage.
 */
export function rateLimitInterceptor(
  rateLimit: RateLimitPort,
  throttlesOf: (method: DescMethod) => readonly RpcThrottle[],
): Interceptor {
  let storeDown = false;
  return (next) => async (req) => {
    const throttles = throttlesOf(req.method);
    if (throttles.length === 0) return next(req);
    const address = clientAddress(req.header, req.contextValues);
    const { principal } = req.contextValues.get(RPC_CREDENTIALS);
    const hits: Promise<RateLimitResult>[] = [];
    for (const t of throttles) {
      const policy = { limit: t.limit, windowSeconds: t.windowSeconds };
      hits.push(
        rateLimit.hit(RPC_THROTTLE_KEY.global('ip', t.name, address), policy),
      );
      if (principal) {
        hits.push(
          rateLimit.hit(
            RPC_THROTTLE_KEY.forTenant(
              principal.tenantId,
              'user',
              t.name,
              principal.userId,
            ),
            policy,
          ),
        );
      }
    }
    let results: RateLimitResult[];
    try {
      results = await Promise.all(hits);
    } catch (err) {
      if (!storeDown) {
        storeDown = true;
        logger.warn(
          'throttle-store-unavailable',
          'RPC rate limit store unavailable; calls are not rate limited until it is back',
          { 'rpc.service': req.method.parent.typeName },
          err,
        );
      }
      return next(req);
    }
    if (storeDown) {
      storeDown = false;
      logger.info('throttle-store-recovered', 'RPC rate limiting resumed');
    }
    const denied = results.filter((r) => !r.allowed);
    if (denied.length > 0) {
      const retryAfter = Math.max(1, ...denied.map((r) => r.resetSeconds));
      throw new AppError('RATE_LIMITED', {
        metadata: { retryAfterSeconds: String(Math.ceil(retryAfter)) },
      });
    }
    return next(req);
  };
}
