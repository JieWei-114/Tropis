import { Injectable } from '@nestjs/common';
import {
  canonicalEventType,
  type UserEventData,
} from '@tropis/contracts-events';
import { createLogger } from '../../../kernel/observability/logger';
import type { ConsumedEvent } from '../../../infrastructure/messaging/event-decoder';
import {
  EventHandler,
  type EventHandlerOptions,
} from '../../../infrastructure/messaging/event-handler.decorator';
import { Idempotency } from '../../../infrastructure/messaging/idempotency';
import { USER_EVENT_SEEN, USER_TOPIC } from '../constants/user.constants';
import {
  USER_EFFECTS,
  type UserEffect,
} from '../constants/user-effects.constants';
import { UserProjectionService } from '../services/user-projection.service';

const EFFECTS = Object.keys(USER_EFFECTS) as UserEffect[];

const EFFECT_SUBSCRIPTIONS = EFFECTS.map(
  (effect): EventHandlerOptions => ({
    topic: USER_TOPIC,
    subscription: USER_EFFECTS[effect],
    type: 'key_shared',
    start: 'retained',
    module: 'user',
  }),
) as [EventHandlerOptions, ...EventHandlerOptions[]];

/** The effect a subscription is for. */
const effectOf = (subscription: string): UserEffect =>
  EFFECTS.find((effect) => USER_EFFECTS[effect] === subscription)!;

/**
 * The durable consumers of user events (outbox → broker → here): one
 * key_shared subscription, keyed by user id, for each effect
 * (user-effects.constants.ts), each applied once per envelope id; a legacy
 * type name is applied as its current name. The effects are
 * UserProjectionService's; ephemeral realtime pushes stay in-process
 * (UserEventHandlers).
 */
@Injectable()
export class UserProcessor {
  private readonly logger = createLogger('user');

  constructor(
    private readonly idempotency: Idempotency,
    private readonly projection: UserProjectionService,
  ) {}

  @EventHandler(...EFFECT_SUBSCRIPTIONS)
  async handle({
    data,
    envelope,
    tenantId,
    subscription,
  }: ConsumedEvent<Partial<UserEventData>>): Promise<void> {
    const effect = effectOf(subscription);
    const userId = data.userId ?? envelope.subject;
    if (typeof userId !== 'string' || !userId) {
      this.logger.warn(
        'event-without-user',
        'User event names no user; acked without effect',
        {
          tenantId,
          'cloudevents.event_id': envelope.id,
          'cloudevents.event_type': envelope.type,
        },
      );
      return;
    }
    await this.idempotency.once(
      USER_EVENT_SEEN.global(effect, envelope.id),
      () =>
        this.projection.apply(
          effect,
          canonicalEventType(envelope.type),
          tenantId,
          userId,
        ),
    );
  }
}
