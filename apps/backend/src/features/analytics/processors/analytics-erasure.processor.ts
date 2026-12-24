import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import {
  EventConsumer,
  type ConsumerHandle,
} from '../../../infrastructure/messaging/event-consumer';
import { onUserErased } from '../../../infrastructure/messaging/user-erasure';
import { ANALYTICS_ERASURE_SUBSCRIPTION } from '../constants/analytics.constants';
import { AnalyticsSinkService } from '../services/analytics-sink.service';

/** Deletes an erased user's rows: the analytics events recorded about them, in both stores. */
@Injectable()
export class AnalyticsErasureProcessor
  implements OnModuleInit, OnModuleDestroy
{
  private subscription: ConsumerHandle | null = null;

  constructor(
    private readonly consumer: EventConsumer,
    private readonly sink: AnalyticsSinkService,
  ) {}

  onModuleInit(): void {
    this.subscription = onUserErased(
      this.consumer,
      'analytics',
      ANALYTICS_ERASURE_SUBSCRIPTION,
      (tenantId, userId) => this.sink.erase(tenantId, userId),
    );
  }

  async onModuleDestroy() {
    await this.subscription?.close();
  }
}
