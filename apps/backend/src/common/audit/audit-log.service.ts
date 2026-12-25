import { randomUUID } from 'crypto';
import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import {
  EVENT_TYPES,
  topicOf,
  type AuditEntryRecordedData,
} from '@tropis/contracts-events';
import { OutboxService } from '../../infrastructure/outbox/outbox.service';
import { createLogger } from '../../kernel/observability/logger';
import { counter } from '../../kernel/observability/metrics';
import { AUDIT_NOT_STORED_METRIC, AUDIT_TARGET_MAX } from './audit.constants';
import { IAuditEntry } from './audit.interface';

export const AUDIT_TOPIC = topicOf(EVENT_TYPES.AUDIT_ENTRY_RECORDED);

/**
 * Records audit entries through the outbox: once the row is written, no outage
 * of the broker or of ClickHouse loses it (AuditProcessor writes it there).
 *
 * The caller does not wait, and a failure never reaches it: an audit store
 * must not take the API down. What it could not store it logs whole, so the
 * entry is still somewhere; shutdown waits for the writes in flight. An entry
 * is not part of the business transaction on purpose: a refused or failed call
 * is audited too, and it has none.
 */
@Injectable()
export class AuditLogService implements OnModuleDestroy {
  private readonly logger = createLogger('audit');
  private readonly pending = new Set<Promise<void>>();
  // Made at start, so that it is there at 0 and the first loss is an increase.
  private readonly notStored = counter(
    AUDIT_NOT_STORED_METRIC,
    'Audit entries that could not be stored and are only in the log',
    [],
  );

  constructor(private readonly outbox: OutboxService) {}

  record(entry: IAuditEntry): void {
    const write = this.write(entry).finally(() => this.pending.delete(write));
    this.pending.add(write);
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all(this.pending);
  }

  private async write(entry: IAuditEntry): Promise<void> {
    const data: AuditEntryRecordedData = {
      action: entry.action,
      actorUserId: entry.actorUserId,
      caller: entry.caller ?? '',
      resource: entry.resource,
      target: (entry.target ?? '').slice(0, AUDIT_TARGET_MAX),
      transport: entry.transport,
      outcome: entry.outcome,
      error: entry.error ?? '',
      traceId: entry.traceId,
      timestamp: entry.timestamp.getTime(),
    };
    const id = randomUUID();
    try {
      await this.outbox.write({
        topic: AUDIT_TOPIC,
        // An aggregate of its own: entries need no order among themselves, and
        // one that cannot be published must not hold back the others.
        aggregateId: `audit-${id}`,
        id,
        type: EVENT_TYPES.AUDIT_ENTRY_RECORDED,
        tenantId: entry.tenantId ?? null,
        data: { ...data },
      });
    } catch (err) {
      this.notStored.inc();
      this.logger.error(
        'entry-not-stored',
        'Audit entry not stored; this record is its only copy',
        err,
        {
          tenantId: entry.tenantId,
          'audit.action': data.action,
          'audit.actor_user_id': data.actorUserId,
          'audit.caller': data.caller,
          'audit.resource': data.resource,
          'audit.target': data.target,
          'audit.transport': data.transport,
          'audit.outcome': data.outcome,
          'audit.error': data.error,
          'audit.trace_id': data.traceId,
          'audit.timestamp': data.timestamp,
        },
      );
    }
  }
}
