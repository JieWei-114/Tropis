import { Inject, Injectable } from '@nestjs/common';
import { EVENT_TYPES } from '@tropis/contracts-events';
import type { ConsumedEvent } from '../../../infrastructure/messaging/event-decoder';
import { EventHandler } from '../../../infrastructure/messaging/event-handler.decorator';
import {
  REALTIME,
  type RealtimePort,
} from '../../../infrastructure/realtime/realtime.port';
import { createLogger } from '../../../kernel/observability/logger';
import {
  TENANT_CONNECTIONS_SUBSCRIPTION,
  TENANT_TOPIC,
} from '../constants/tenant.constants';
import { TenantDirectoryService } from '../services/tenant-directory.service';

/**
 * Ends the open streams and sockets of a tenant that was suspended. The realtime
 * role does not read the broker, which would show the process strangers reach
 * every event; it hears of it on the realtime channel, in every pod.
 */
@Injectable()
export class TenantProcessor {
  private readonly logger = createLogger('tenant');

  constructor(
    private readonly tenants: TenantDirectoryService,
    @Inject(REALTIME) private readonly realtime: RealtimePort,
  ) {}

  /** Safe to repeat, so a delivery that comes twice needs no record. */
  @EventHandler({
    topic: TENANT_TOPIC,
    subscription: TENANT_CONNECTIONS_SUBSCRIPTION,
    start: 'retained',
    module: 'tenant',
  })
  async disconnect({
    envelope,
    tenantId,
  }: ConsumedEvent<unknown>): Promise<void> {
    if (envelope.type !== EVENT_TYPES.TENANT_SUSPENDED) return;
    // Read again, for two reasons: a client that reconnects must not find the
    // tenant still active in the cache, and an old event must not cut off a
    // tenant that is active again.
    const tenant = await this.tenants.refresh(tenantId);
    if (tenant?.status !== 'suspended') return;
    await this.realtime.disconnectTenant(tenantId);
    this.logger.info(
      'suspension-applied',
      'Tenant suspended; its open connections are told to end',
      { tenantId, 'cloudevents.event_id': envelope.id },
    );
  }
}
