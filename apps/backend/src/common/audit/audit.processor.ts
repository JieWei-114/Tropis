import {
  Inject,
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { AuditEntryRecordedData } from '@tropis/contracts-events';
import {
  EventConsumer,
  type ConsumerHandle,
} from '../../infrastructure/messaging/event-consumer';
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
 * Worker role: writes the recorded entries to logs.audit_log, once per event.
 * A failed insert is thrown, so the broker delivers the entry again. An entry
 * of no tenant (a refused request that named none) is a platform row, with an
 * empty tenant_id.
 */
@Injectable()
export class AuditProcessor implements OnModuleInit, OnModuleDestroy {
  private subscription: ConsumerHandle | null = null;

  constructor(
    private readonly consumer: EventConsumer,
    @Inject(OLAP) private readonly olap: OlapPort,
  ) {}

  onModuleInit(): void {
    this.subscription = this.consumer.start<AuditEntryRecordedData>({
      topic: AUDIT_TOPIC,
      subscription: AUDIT_SUBSCRIPTION,
      // Entries recorded before the first worker ran count too.
      start: 'retained',
      module: 'audit',
      handle: ({ data, envelope, tenantId }) =>
        this.store(envelope.id, data, tenantId),
      handlePlatform: ({ data, envelope }) => this.store(envelope.id, data),
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.subscription?.close();
  }

  private async store(
    eventId: string,
    entry: AuditEntryRecordedData,
    tenantId?: TenantId,
  ): Promise<void> {
    const row = {
      timestamp: entry.timestamp,
      action: entry.action,
      actor_user_id: entry.actorUserId ?? '',
      caller: entry.caller ?? '',
      resource: entry.resource ?? '',
      transport: entry.transport ?? '',
      outcome: entry.outcome ?? '',
      error: entry.error ?? '',
      trace_id: entry.traceId ?? '',
    };
    await this.consumer.once(AUDIT_ENTRY_WRITTEN.global(eventId), () =>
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
