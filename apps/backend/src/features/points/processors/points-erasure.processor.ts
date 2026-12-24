import { Injectable } from '@nestjs/common';
import {
  eraseUserOf,
  OnUserErased,
  type UserErasedEvent,
} from '../../../infrastructure/messaging/user-erasure';
import { POINTS_ERASURE_SUBSCRIPTION } from '../constants/points.constants';
import { PointsErasureService } from '../services/points-erasure.service';

@Injectable()
export class PointsErasureProcessor {
  constructor(private readonly erasure: PointsErasureService) {}

  @OnUserErased('points', POINTS_ERASURE_SUBSCRIPTION)
  handle(event: UserErasedEvent): Promise<void> {
    return eraseUserOf(event, (tenantId, userId) =>
      this.erasure.forget(tenantId, userId),
    );
  }
}
