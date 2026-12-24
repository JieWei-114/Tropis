import { Injectable } from '@nestjs/common';
import {
  eraseUserOf,
  OnUserErased,
  type UserErasedEvent,
} from '../../../infrastructure/messaging/user-erasure';
import { TRACKING_ERASURE_SUBSCRIPTION } from '../constants/tracking.constants';
import { TrackingSinkService } from '../services/tracking-sink.service';

/** Deletes an erased user's rows: what they did in the product. */
@Injectable()
export class TrackingErasureProcessor {
  constructor(private readonly sink: TrackingSinkService) {}

  @OnUserErased('tracking', TRACKING_ERASURE_SUBSCRIPTION)
  handle(event: UserErasedEvent): Promise<void> {
    return eraseUserOf(event, (tenantId, userId) =>
      this.sink.erase(tenantId, userId),
    );
  }
}
