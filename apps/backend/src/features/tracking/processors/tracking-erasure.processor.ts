import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import {
  EventConsumer,
  type ConsumerHandle,
} from '../../../infrastructure/messaging/event-consumer';
import { onUserErased } from '../../../infrastructure/messaging/user-erasure';
import { TRACKING_ERASURE_SUBSCRIPTION } from '../constants/tracking.constants';
import { TrackingSinkService } from '../services/tracking-sink.service';

/** Deletes an erased user's rows: what they did in the product. */
@Injectable()
export class TrackingErasureProcessor implements OnModuleInit, OnModuleDestroy {
  private subscription: ConsumerHandle | null = null;

  constructor(
    private readonly consumer: EventConsumer,
    private readonly sink: TrackingSinkService,
  ) {}

  onModuleInit(): void {
    this.subscription = onUserErased(
      this.consumer,
      'tracking',
      TRACKING_ERASURE_SUBSCRIPTION,
      (tenantId, userId) => this.sink.erase(tenantId, userId),
    );
  }

  async onModuleDestroy() {
    await this.subscription?.close();
  }
}
