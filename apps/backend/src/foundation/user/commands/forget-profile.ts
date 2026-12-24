import type { TenantId } from '../../../kernel/keyspace';
import { createLogger } from '../../../kernel/observability/logger';
import type { CachePort } from '../../../infrastructure/cache/cache.port';
import { USER_PROFILE_CACHE } from '../constants/user.constants';

const logger = createLogger('user');

/**
 * Removes the cached profile after a change is committed. A cache that cannot
 * be reached must not turn that into an error the caller would retry: the
 * event of the change removes the entry again, and it expires by itself.
 */
export async function forgetProfile(
  cache: CachePort,
  tenantId: TenantId,
  userId: string,
): Promise<void> {
  try {
    await cache.del(USER_PROFILE_CACHE.forTenant(tenantId, userId));
  } catch (err) {
    logger.warn(
      'profile-cache-stale',
      'The user changed, but the cached profile could not be removed',
      { 'user.id': userId, 'tenant.id': tenantId },
      err,
    );
  }
}
