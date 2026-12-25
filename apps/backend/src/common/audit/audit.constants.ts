import { defineKey } from '../../kernel/keyspace';

/** Entries that only the log still has; alerts.yml reads it. */
export const AUDIT_NOT_STORED_METRIC = 'tropis_audit_entries_not_stored_total';

/**
 * A ReplacingMergeTree by event id: an entry whose insert was answered late or
 * not at all is written again, so read it with FINAL to count it once.
 */
export const AUDIT_LOG_TABLE = 'logs.audit_log_v2';

/** Longest target kept; a call that failed validation may hold anything. */
export const AUDIT_TARGET_MAX = 256;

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
