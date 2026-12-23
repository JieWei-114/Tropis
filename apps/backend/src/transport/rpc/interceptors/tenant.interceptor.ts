import type { Interceptor } from '@connectrpc/connect';
import type { TenantId } from '../../../kernel/keyspace';
import { resolveTenant } from '../../../kernel/tenant/tenant-resolution';
import { runInTenant } from '../../../kernel/tenant/tenant.context';
import { RPC_CREDENTIALS } from '../rpc-authz.service';
import { toConnectError } from '../rpc-errors';
import { setSpanTenant } from '../../../kernel/observability/propagation';
import { setRequestTenant } from '../../../kernel/observability/request-context';
import { createLogger } from '../../../kernel/observability/logger';
import { AppError } from '../../../kernel/errors';
import {
  ANY_TENANT,
  RPC_SERVICE_CALLER,
  RPC_SERVICE_CALLER_TENANTS,
} from './service-identity.interceptor';

const logger = createLogger('rpc-tenant');

/**
 * Binds the call's tenant (kernel/tenant/tenant-resolution.ts): the verified
 * token's tenant, else the X-Tenant-ID header of a call without a valid
 * token. A header that contradicts the token is rejected; a call with
 * neither runs unscoped, and any tenant-scoped read in it fails with
 * TENANT_REQUIRED.
 *
 * An internal caller (service identity) is held to its own tenants: a tenant
 * outside its list, whether named by the header or by a user token it
 * forwards, is refused with FORBIDDEN before anything runs.
 */
export function tenantInterceptor(): Interceptor {
  return (next) => (req) => {
    const { principal } = req.contextValues.get(RPC_CREDENTIALS);
    let tenantId: TenantId | undefined;
    try {
      tenantId = resolveTenant(
        principal?.tenantId,
        req.header.get('x-tenant-id'),
      );
    } catch (err) {
      throw toConnectError(err);
    }
    if (!tenantId) return next(req);
    const allowed = req.contextValues.get(RPC_SERVICE_CALLER_TENANTS);
    if (allowed && allowed !== ANY_TENANT && !allowed.includes(tenantId)) {
      const caller = req.contextValues.get(RPC_SERVICE_CALLER);
      logger.warn(
        'caller-tenant-refused',
        'Internal caller asked for a tenant outside its list; refused',
        { 'rpc.caller': caller, 'tenant.id': tenantId },
      );
      throw toConnectError(
        new AppError('FORBIDDEN', {
          detail: `Caller ${caller} may not act for this tenant`,
        }),
      );
    }
    setRequestTenant(tenantId);
    setSpanTenant(tenantId);
    return runInTenant(tenantId, () => next(req));
  };
}
