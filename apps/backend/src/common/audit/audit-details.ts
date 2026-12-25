import { AsyncLocalStorage } from 'async_hooks';
import type { IAuditEntry } from './audit.interface';

/** What only the handler can tell of the call it serves. */
export type AuditDetails = Partial<
  Pick<IAuditEntry, 'actorUserId' | 'tenantId' | 'target'>
>;

const storage = new AsyncLocalStorage<AuditDetails>();

/** Runs an audited handler; describeAudit() inside it fills `details`. */
export function collectAuditDetails<T>(details: AuditDetails, fn: () => T): T {
  return storage.run(details, fn);
}

/**
 * Adds to the audit entry of the current call what the request did not say:
 * who signed in, which account was tried, the id of a new record. Does
 * nothing in a call that is not audited.
 */
export function describeAudit(details: AuditDetails): void {
  const current = storage.getStore();
  if (current) Object.assign(current, details);
}
