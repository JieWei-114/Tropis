import type { HealthCheckable } from '../capability';

/**
 * Policy — authorization decisions. decide() resolves only with a decision
 * the engine made; an engine that cannot answer rejects with
 * SERVICE_UNAVAILABLE, so nothing is allowed (fail closed) and the caller
 * sees a retryable outage instead of a permission denial.
 */
export const POLICY = Symbol('POLICY');

/** Who asks, as the token verifier resolved them for this call. */
export interface PolicySubject {
  id: string;
  tenant: string;
  roles: readonly string[];
}

/** The question, in the shape policy/authz.rego reads it. */
export interface PolicyInput {
  subject: PolicySubject;
  action: string;
  resource: {
    type: string;
    /** The user the record belongs to, for the resources one user owns. */
    owner?: string;
  };
}

export interface PolicyDecision {
  allow: boolean;
  /** Why, as a stable word for logs and the audit trail; not for the caller. */
  reason: string;
}

export interface PolicyPort extends HealthCheckable {
  decide(input: PolicyInput): Promise<PolicyDecision>;
  /**
   * Every `resource:action` the subject's roles grant, sorted, for a client
   * that decides what to show. Never a substitute for decide(), which also
   * knows whose record it is.
   */
  permissions(subject: PolicySubject): Promise<string[]>;
}
