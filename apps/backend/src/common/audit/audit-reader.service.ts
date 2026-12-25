import { Inject, Injectable } from '@nestjs/common';
import { CapabilityDisabledError } from '../../infrastructure/capability';
import { OLAP, type OlapPort } from '../../infrastructure/olap/olap.port';
import { AppError } from '../../kernel/errors';
import type { TenantId } from '../../kernel/keyspace';
import { createLogger } from '../../kernel/observability/logger';
import { AUDIT_LOG_TABLE, type AuditOutcome } from './audit.constants';

/** Longest a read may take: the console gives up after ten seconds. */
const MAX_READ_SECONDS = 8;

export interface AuditPeriod {
  from: Date;
  /** Not included. */
  to: Date;
}

export interface AuditFilter {
  actorUserId?: string;
  action?: string;
  outcome?: AuditOutcome;
}

/** Where a page continues: after this entry, going back in time. */
export interface AuditPosition {
  at: number;
  id: string;
}

export interface AuditRecord {
  id: string;
  /** Epoch ms. */
  at: number;
  action: string;
  actorUserId: string;
  caller: string;
  resource: string;
  target: string;
  transport: string;
  outcome: string;
  error: string;
  traceId: string;
}

/**
 * Reads one tenant's audit trail. Entries of no tenant are never in it: a
 * tenant's admin is not whom they concern.
 */
@Injectable()
export class AuditReader {
  private readonly logger = createLogger('audit');

  constructor(@Inject(OLAP) private readonly olap: OlapPort) {}

  /**
   * Entries of the period, newest first. The position is the end of the sort
   * key, not an offset: a deep page costs what the first does, and what is
   * recorded meanwhile moves nothing. The period keeps FINAL to its partitions.
   */
  async list(
    tenantId: TenantId,
    { from, to }: AuditPeriod,
    { actorUserId, action, outcome }: AuditFilter,
    limit: number,
    after?: AuditPosition,
  ): Promise<AuditRecord[]> {
    const rows = await this.read<Omit<AuditRecord, 'at'> & { at: string }>(
      tenantId,
      `
        SELECT event_id AS id, toUnixTimestamp64Milli(timestamp) AS at,
               action, actor_user_id AS actorUserId, caller, resource, target,
               transport, outcome, error, trace_id AS traceId
        FROM ${AUDIT_LOG_TABLE} FINAL
        WHERE tenant_id = {tenant_id:String}
          AND timestamp >= fromUnixTimestamp64Milli({from:Int64})
          AND timestamp < fromUnixTimestamp64Milli({to:Int64})
          ${action ? 'AND action = {action:String}' : ''}
          ${actorUserId ? 'AND actor_user_id = {actor:String}' : ''}
          ${outcome ? 'AND outcome = {outcome:String}' : ''}
          ${after ? 'AND (timestamp, event_id) < (fromUnixTimestamp64Milli({at:Int64}), {id:String})' : ''}
        ORDER BY timestamp DESC, event_id DESC
        LIMIT {limit:UInt32}
        SETTINGS max_execution_time = ${MAX_READ_SECONDS}
      `,
      {
        from: from.getTime(),
        to: to.getTime(),
        limit,
        ...(action && { action }),
        ...(actorUserId && { actor: actorUserId }),
        ...(outcome && { outcome }),
        ...(after && { at: after.at, id: after.id }),
      },
    );
    return rows.map((row) => ({ ...row, at: Number(row.at) }));
  }

  /** Every action somebody took in the period, by name. */
  async actions(
    tenantId: TenantId,
    { from, to }: AuditPeriod,
  ): Promise<string[]> {
    const rows = await this.read<{ action: string }>(
      tenantId,
      `
        SELECT DISTINCT action FROM ${AUDIT_LOG_TABLE}
        WHERE tenant_id = {tenant_id:String}
          AND timestamp >= fromUnixTimestamp64Milli({from:Int64})
          AND timestamp < fromUnixTimestamp64Milli({to:Int64})
        ORDER BY action
        LIMIT 200
        SETTINGS max_execution_time = ${MAX_READ_SECONDS}
      `,
      { from: from.getTime(), to: to.getTime() },
    );
    return rows.map((row) => row.action);
  }

  /** A failed read is an error, never an empty log. */
  private async read<T extends Record<string, unknown>>(
    tenantId: TenantId,
    sql: string,
    params: Record<string, unknown>,
  ): Promise<T[]> {
    try {
      return await this.olap.query<T>(tenantId, sql, params);
    } catch (err) {
      if (err instanceof CapabilityDisabledError) throw err;
      this.logger.warn(
        'read-failed',
        'Audit log query failed; answering UNAVAILABLE',
        { tenantId },
        err,
      );
      throw new AppError('SERVICE_UNAVAILABLE', {
        detail: 'The audit log is unavailable',
        cause: err,
      });
    }
  }
}
