/** Authorization resources (policy/authz.rego): failed work, the audit log, the stack report. */
export const OPS_RESOURCE = 'ops';
export const AUDIT_RESOURCE = 'audit';
export const STACK_RESOURCE = 'stack';

/** Entries of the audit log on a page, unless asked for fewer or more. */
export const AUDIT_PAGE_SIZE = 100;
export const MAX_AUDIT_PAGE_SIZE = 200;

const DAY_MS = 24 * 3600_000;
/** The days before its end a read of the audit log covers when no start is named. */
export const AUDIT_DEFAULT_PERIOD_MS = 7 * DAY_MS;
/** Longest period one read covers; the log goes back two years. */
export const AUDIT_MAX_PERIOD_MS = 366 * DAY_MS;
