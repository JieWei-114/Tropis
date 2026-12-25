import { Injectable } from '@nestjs/common';
import type { TenantId } from '../../../kernel/keyspace';
import { createLogger } from '../../../kernel/observability/logger';
import {
  CapabilityDisabledError,
  WorkInProgressError,
} from '../../../infrastructure/capability';
import type { IEventLog } from '../interfaces/analytics.interface';
import { AnalyticsRepository } from '../repositories/analytics.repository';
import { EventLogRepository } from '../repositories/event-log.repository';

/** The OLAP side of recorded analytics events. */
@Injectable()
export class AnalyticsSinkService {
  private readonly logger = createLogger('analytics');

  constructor(
    private readonly analyticsRepo: AnalyticsRepository,
    private readonly eventLog: EventLogRepository,
  ) {}

  /** Throws when the OLAP store rejects the row, so the event is redelivered. */
  async store(tenantId: TenantId, event: IEventLog): Promise<void> {
    await this.analyticsRepo.insertEvent(tenantId, {
      event_id: event.eventId,
      event_type: event.eventType,
      user_id: event.userId,
      payload: JSON.stringify(event.metadata ?? {}),
      ts: event.timestamp,
    });
    this.logger.debug('event-written', 'Event written to OLAP', {
      'analytics.event_id': event.eventId,
      'analytics.event_type': event.eventType,
    });
  }

  /**
   * Deletes the events recorded about a user, in both stores, when their data
   * is erased. One store that fails or is not done does not hold up the other;
   * the erasure is done when both are.
   */
  async erase(tenantId: TenantId, userId: string): Promise<void> {
    const results = await Promise.allSettled([
      this.eventLog.eraseUser(tenantId, userId),
      this.analyticsRepo.eraseUser(tenantId, userId),
    ]);
    const open = results
      .map((r) => (r.status === 'rejected' ? (r.reason as Error) : null))
      // A store that is switched off holds nothing to delete.
      .filter((err) => err && !(err instanceof CapabilityDisabledError));
    // A failure before "not done yet", which would hide it.
    const failed = open.find((err) => !(err instanceof WorkInProgressError));
    if (open.length) throw failed ?? open[0]!;
    this.logger.info('user-erased', "Erased user's analytics events deleted", {
      tenantId,
      'user.id': userId,
    });
  }
}
