import type { ConfigService } from '@nestjs/config';
import { defineKey, type TenantId } from '../../kernel/keyspace';
import type { RateLimitHit } from './rate-limit';

/** Calls of one tenant's members and partners together: forTenant(tenant). */
export const TENANT_QUOTA_KEY = defineKey({
  capability: 'ratelimit',
  module: 'edge',
  name: 'tenant-quota',
  version: 'v1',
});

/** Calls signed with one API key: forTenant(tenant, keyId). */
export const API_KEY_QUOTA_KEY = defineKey({
  capability: 'ratelimit',
  module: 'edge',
  name: 'api-key-quota',
  version: 'v1',
});

/** The highest quota a key can be issued with (api_key_admin.proto). */
export const API_KEY_QUOTA_MAX = 100_000;

/** HTTP calls of one signed-in user: forTenant(tenant, userId). */
export const HTTP_USER_QUOTA_KEY = defineKey({
  capability: 'ratelimit',
  module: 'edge',
  name: 'http-user',
  version: 'v1',
});

/** The window every quota is counted over (RATE_LIMIT_TTL_MS). */
export const quotaWindowSeconds = (config: ConfigService): number =>
  Math.max(1, Math.ceil(config.getOrThrow<number>('RATE_LIMIT_TTL_MS') / 1000));

/**
 * What one tenant may use of a deployment it shares with the others. Limits
 * per user do not bound it: a tenant with many users, or one script with many
 * accounts, stays under each of them while it takes the database pool from
 * everyone. One counter over HTTP, RPC and signed calls, so splitting the
 * traffic does not split the bill.
 *
 * Only for a tenant proven by a token or a signature. Counted by an unsigned
 * X-Tenant-ID, anyone could use up a tenant's quota for it.
 */
export function tenantQuota(
  config: ConfigService,
): (tenantId: TenantId) => RateLimitHit {
  const limit = config.getOrThrow<number>('RATE_LIMIT_TENANT');
  const windowSeconds = quotaWindowSeconds(config);
  return (tenantId) => ({
    key: TENANT_QUOTA_KEY.forTenant(tenantId),
    limit,
    windowSeconds,
  });
}
