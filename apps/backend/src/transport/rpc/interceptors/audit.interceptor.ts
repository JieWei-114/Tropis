import type { DescMethod } from '@bufbuild/protobuf';
import type { Interceptor } from '@connectrpc/connect';
import { getRequestId } from '../../http/middleware/correlation-id.middleware';
import type { AuditLogService } from '../../../common/audit/audit-log.service';
import {
  collectAuditDetails,
  type AuditDetails,
} from '../../../common/audit/audit-details';
import { AUDIT_OUTCOME } from '../../../common/audit/audit.constants';
import type { IAuditEntry } from '../../../common/audit/audit.interface';
import { currentTenant } from '../../../kernel/tenant/tenant.context';
import { RPC_CREDENTIALS } from '../rpc-authz.service';
import { errorMessage } from '../rpc-errors';
import { RPC_SERVICE_CALLER } from './service-identity.interceptor';

/** What the audit trail needs to know about the handler behind a method. */
export interface RpcAuditTarget {
  /** Action name from @Audited on the handler (or its class). */
  action?: string;
  /** `<ImplementingClass>.<method>`. */
  resource: string;
  /** The request field holding the id of the record acted on. */
  targetField?: string;
}

/** The id the declared field holds; a stream has no message yet. */
function targetId(
  req: { stream: boolean; message: unknown },
  field: string | undefined,
): string | undefined {
  if (!field || req.stream) return undefined;
  const value = (req.message as Record<string, unknown>)[field];
  return typeof value === 'string' ? value : undefined;
}

/**
 * Writes an audit entry for every call whose handler is marked
 * @Audited('action'), with outcome success or error. The actor and tenant
 * come from the verified token only: an unverifiable token yields an empty
 * actor rather than letting a forged `sub` be attributed. A call on the
 * internal tier also names the calling service, so the entry says who did it
 * and for whom; the handler may add what the request did not say
 * (describeAudit). Recording is
 * fire-and-forget inside AuditLogService, so audit failures never affect the
 * call.
 */
export function auditInterceptor(
  auditLog: AuditLogService,
  targetOf: (method: DescMethod) => RpcAuditTarget | undefined,
): Interceptor {
  return (next) => async (req) => {
    const target = targetOf(req.method);
    if (!target?.action) return next(req);

    const { principal } = req.contextValues.get(RPC_CREDENTIALS);
    const base: Omit<IAuditEntry, 'outcome' | 'timestamp' | 'error'> = {
      action: target.action,
      actorUserId: principal?.userId ?? '',
      caller: req.contextValues.get(RPC_SERVICE_CALLER),
      tenantId: principal?.tenantId ?? currentTenant(),
      resource: target.resource,
      target: targetId(req, target.targetField),
      transport: 'rpc',
      traceId: getRequestId(),
    };

    const details: AuditDetails = {};

    try {
      const res = await collectAuditDetails(details, () => next(req));
      auditLog.record({
        ...base,
        ...details,
        outcome: AUDIT_OUTCOME.SUCCESS,
        timestamp: new Date(),
      });
      return res;
    } catch (err) {
      auditLog.record({
        ...base,
        ...details,
        outcome: AUDIT_OUTCOME.ERROR,
        error: errorMessage(err),
        timestamp: new Date(),
      });
      throw err;
    }
  };
}
