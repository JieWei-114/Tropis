import type { DescMethod } from '@bufbuild/protobuf';
import type { Interceptor } from '@connectrpc/connect';
import { defineKey } from '../../../kernel/keyspace';
import type { TenantId } from '../../../kernel/keyspace';
import { usageMetrics } from '../../../kernel/observability/usage-metrics';
import type { RateLimitPort } from '../../../infrastructure/ratelimit/ratelimit.port';
import { RateLimitGate, type RateLimitHit } from '../../pipeline/rate-limit';
import { clientAddress, RPC_CREDENTIALS } from '../rpc-authz.service';

/** RPC rate-limit counters: global('ip', name, address) and forTenant(tenant, 'user', name, userId). */
export const RPC_THROTTLE_KEY = defineKey({
  capability: 'ratelimit',
  module: 'rpc',
  name: 'throttle',
  version: 'v1',
});

/** One named limit applied to a method (transport/http/guards/throttle-limits.ts). */
export interface RpcThrottle {
  name: string;
  limit: number;
  windowSeconds: number;
}

/**
 * What one rate-limit interceptor counts: `ip`, every call per client
 * address, placed before authentication; `user`, a call with a verified token
 * per user and per tenant, placed after it (it needs the principal).
 */
export type RpcThrottleScope = 'ip' | 'user';

/**
 * Rate-limits the public RPC listener with the same named limits as HTTP:
 * `default` on every method, plus each limit the handler selects with
 * @Throttle({ <name>: {} }). Every call is counted per client address;
 * a call with a verified token is also counted per user, so neither many
 * accounts behind one address nor one account spread over many addresses
 * escapes a limit. With a token, the call also counts against its tenant's
 * quota (pipeline/quotas.ts). Methods with no throttles (health, reflection) are not
 * counted.
 *
 * Two interceptors, one per scope, around authentication: verifying a token
 * costs store reads (revocation, member, tenant), so the address is counted
 * first, and a client replaying a revoked or stolen token is refused by its
 * address before it costs any of them.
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
  scope: RpcThrottleScope,
  tenantHit: (tenantId: TenantId) => RateLimitHit,
): Interceptor {
  const gate = new RateLimitGate(rateLimit, 'rpc');
  return (next) => async (req) => {
    const throttles = throttlesOf(req.method);
    if (throttles.length === 0) return next(req);
    const principal =
      scope === 'user'
        ? req.contextValues.get(RPC_CREDENTIALS).principal
        : undefined;
    if (scope === 'user' && !principal) return next(req);
    const address =
      scope === 'ip' ? clientAddress(req.header, req.contextValues) : '';
    const hits: RateLimitHit[] = throttles.map((t) => ({
      key:
        scope === 'ip'
          ? RPC_THROTTLE_KEY.global('ip', t.name, address)
          : RPC_THROTTLE_KEY.forTenant(
              principal!.tenantId,
              'user',
              t.name,
              principal!.userId,
            ),
      limit: t.limit,
      windowSeconds: t.windowSeconds,
    }));
    const fields = { 'rpc.service': req.method.parent.typeName };
    if (!principal) {
      await gate.check(hits, fields);
      return next(req);
    }
    const { tenantId } = principal;
    try {
      await gate.check([...hits, tenantHit(tenantId)], fields);
    } catch (err) {
      usageMetrics.tenantRequest(tenantId, 'rpc', 'limited');
      throw err;
    }
    usageMetrics.tenantRequest(tenantId, 'rpc', 'allowed');
    return next(req);
  };
}
