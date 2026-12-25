import { Inject, Injectable } from '@nestjs/common';
import type { AuditEntryRecordedData } from '@tropis/contracts-events';
import type { ConsumedEvent } from '../../infrastructure/messaging/event-decoder';
import { EventHandler } from '../../infrastructure/messaging/event-handler.decorator';
import { Idempotency } from '../../infrastructure/messaging/idempotency';
import { OLAP, type OlapPort } from '../../infrastructure/olap/olap.port';
import type { TenantId } from '../../kernel/keyspace';
import { runGlobal } from '../../kernel/tenant/tenant.context';
import { AUDIT_TOPIC } from './audit-log.service';
import {
  AUDIT_ENTRY_WRITTEN,
  AUDIT_LOG_TABLE,
  AUDIT_SUBSCRIPTION,
  PLATFORM_SCOPE_TENANT,
} from './audit.constants';

/**
 * Worker role: writes the recorded entries to AUDIT_LOG_TABLE, once per event.
 * A failed insert is thrown, so the broker delivers the entry again; if
 * ClickHouse had stored it after all, the row's event id makes the table keep
 * one of the two. An entry
 * of no tenant (a refused request that named none) is a platform row, with an
 * empty tenant_id.
 */
@Injectable()
export class AuditProcessor {
  constructor(
    private readonly idempotency: Idempotency,
    @Inject(OLAP) private readonly olap: OlapPort,
  ) {}

  @EventHandler({
    topic: AUDIT_TOPIC,
    subscription: AUDIT_SUBSCRIPTION,
    // Entries recorded before the first worker ran count too.
    start: 'retained',
    module: 'audit',
    platform: true,
  })
  async store({
    data: entry,
    envelope,
    tenantId,
  }: ConsumedEvent<AuditEntryRecordedData, TenantId | null>): Promise<void> {
    const row = {
      event_id: envelope.id,
      timestamp: entry.timestamp,
      action: entry.action,
      actor_user_id: entry.actorUserId ?? '',
      caller: entry.caller ?? '',
      resource: entry.resource ?? '',
      target: entry.target ?? '',
      transport: entry.transport ?? '',
      outcome: entry.outcome ?? '',
      error: entry.error ?? '',
      trace_id: entry.traceId ?? '',
    };
    await this.idempotency.once(AUDIT_ENTRY_WRITTEN.global(envelope.id), () =>
      tenantId
        ? this.olap.insert(tenantId, AUDIT_LOG_TABLE, [row])
        : runGlobal(() =>
            this.olap.insertGlobal(AUDIT_LOG_TABLE, [
              { ...row, tenant_id: PLATFORM_SCOPE_TENANT },
            ]),
          ),
    );
  }
}
