import { Injectable } from '@nestjs/common';
import type { TenantId } from '../../../kernel/keyspace';
import { createLogger } from '../../../kernel/observability/logger';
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

  /** Deletes the events recorded about a user, in both stores, when their data is erased. */
  async erase(tenantId: TenantId, userId: string): Promise<void> {
    await this.eventLog.eraseUser(tenantId, userId);
    await this.analyticsRepo.eraseUser(tenantId, userId);
    this.logger.info('user-erased', "Erased user's analytics events deleted", {
      tenantId,
      'user.id': userId,
    });
  }
}
