import { Injectable } from '@nestjs/common';
import {
  eraseUserOf,
  OnUserErased,
  type UserErasedEvent,
} from '../../../infrastructure/messaging/user-erasure';
import { ANALYTICS_ERASURE_SUBSCRIPTION } from '../constants/analytics.constants';
import { AnalyticsSinkService } from '../services/analytics-sink.service';

/** Deletes an erased user's rows: the analytics events recorded about them, in both stores. */
@Injectable()
export class AnalyticsErasureProcessor {
  constructor(private readonly sink: AnalyticsSinkService) {}

  @OnUserErased('analytics', ANALYTICS_ERASURE_SUBSCRIPTION)
  handle(event: UserErasedEvent): Promise<void> {
    return eraseUserOf(event, (tenantId, userId) =>
      this.sink.erase(tenantId, userId),
    );
  }
}
