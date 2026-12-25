import type { TenantId } from '../../kernel/keyspace';
import { AuditOutcome } from './audit.constants';

/** One security-relevant event, as written to ClickHouse (AUDIT_LOG_TABLE). */
export interface IAuditEntry {
  action: string;
  actorUserId: string;
  /** The internal service that made the call, on the internal tier only. */
  caller?: string;
  /** Absent for a platform-scope action (no tenant resolved). */
  tenantId?: TenantId;
  resource: string;
  /**
   * Whom or what the action touched: an id, or for a refused sign-in the keyed
   * hash (hashEmail) of the email that was tried. Never an email or a name.
   */
  target?: string;
  transport: 'http' | 'rpc' | 'ws';
  outcome: AuditOutcome;
  error?: string;
  traceId: string;
  timestamp: Date;
}
