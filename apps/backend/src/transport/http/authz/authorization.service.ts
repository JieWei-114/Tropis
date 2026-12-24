import { Inject, Injectable } from '@nestjs/common';
import { AuditLogService } from '../../../common/audit/audit-log.service';
import { AUDIT_OUTCOME } from '../../../common/audit/audit.constants';
import type { IAuditEntry } from '../../../common/audit/audit.interface';
import {
  POLICY,
  type PolicyDecision,
  type PolicyPort,
  type PolicySubject,
} from '../../../infrastructure/policy/policy.port';
import type { Principal } from '../../../kernel/auth/token-verifier.port';
import { AppError } from '../../../kernel/errors';
import { counter } from '../../../kernel/observability/metrics';
import { getRequestId } from '../middleware/correlation-id.middleware';

export const AUTHZ_DECISIONS_METRIC = 'tropis_authz_decisions_total';

export interface AuthorizationRequest {
  subject: Pick<Principal, 'userId' | 'tenantId' | 'roles'>;
  resource: string;
  action: string;
  /** User id of the record's owner, for a resource one user owns. */
  owner?: string;
  transport: IAuditEntry['transport'];
}

const toPolicy = ({
  userId,
  tenantId,
  roles,
}: AuthorizationRequest['subject']): PolicySubject => ({
  id: userId,
  tenant: tenantId,
  roles,
});

/**
 * Every authorization decision, through the policy capability. `assert` is
 * what @Authorize enforces; `allows` is for a handler that branches on a
 * permission instead of requiring it.
 *
 * It keeps the decision log a policy server would: every decision is
 * counted by resource, action and reason, and every refusal of `assert` is
 * written to the audit trail with who asked, for what and why not. An allowed
 * call is in the trail only when its handler is @Audited (every change is):
 * one row per allowed read would bury the refusals and cost an insert a call.
 */
@Injectable()
export class AuthorizationService {
  private readonly decisions = counter(
    AUTHZ_DECISIONS_METRIC,
    'Authorization decisions by resource, action and reason',
    ['resource', 'action', 'reason'],
  );

  constructor(
    @Inject(POLICY) private readonly policy: PolicyPort,
    private readonly audit: AuditLogService,
  ) {}

  async allows(request: AuthorizationRequest): Promise<boolean> {
    return (await this.decide(request)).allow;
  }

  async assert(request: AuthorizationRequest): Promise<void> {
    const { allow, reason } = await this.decide(request);
    if (allow) return;
    const { subject, resource, action, owner, transport } = request;
    this.audit.record({
      action: 'authz.denied',
      actorUserId: subject.userId,
      tenantId: subject.tenantId,
      resource: `${resource}:${action}${owner ? ` owner=${owner}` : ''}`,
      transport,
      outcome: AUDIT_OUTCOME.ERROR,
      error: reason,
      traceId: getRequestId(),
      timestamp: new Date(),
    });
    throw new AppError('FORBIDDEN', {
      detail: `Permission denied: ${action} on ${resource}`,
    });
  }

  /** What the subject's roles grant, as `resource:action`, to show it by. */
  permissions(subject: AuthorizationRequest['subject']): Promise<string[]> {
    return this.policy.permissions(toPolicy(subject));
  }

  private async decide(request: AuthorizationRequest): Promise<PolicyDecision> {
    const { subject, resource, action, owner } = request;
    const decision = await this.policy.decide({
      subject: toPolicy(subject),
      action,
      resource: { type: resource, ...(owner !== undefined && { owner }) },
    });
    // Bounded labels: resources and actions are the ones handlers declare.
    this.decisions.inc({ resource, action, reason: decision.reason });
    return decision;
  }
}
