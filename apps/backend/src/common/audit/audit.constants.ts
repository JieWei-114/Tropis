import { defineKey } from '../../kernel/keyspace';

export const AUDIT_LOG_TABLE = 'logs.audit_log';

export const AUDIT_OUTCOME = {
  SUCCESS: 'success',
  ERROR: 'error',
} as const;

export type AuditOutcome = (typeof AUDIT_OUTCOME)[keyof typeof AUDIT_OUTCOME];

export const AUDIT_SUBSCRIPTION = 'audit-writer-sub';

/** Consumer dedup per entry: global(eventId). */
export const AUDIT_ENTRY_WRITTEN = defineKey({
  capability: 'dedup',
  module: 'audit',
  name: 'entry-written',
  version: 'v1',
});

/** tenant_id of an audit row for an action that resolved no tenant. */
export const PLATFORM_SCOPE_TENANT = '';
