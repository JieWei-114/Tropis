import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import {
  canonicalEventType,
  type UserEventData,
} from '@tropis/contracts-events';
import { createLogger } from '../../../kernel/observability/logger';
import {
  EventConsumer,
  type ConsumedEvent,
  type ConsumerHandle,
} from '../../../infrastructure/messaging/event-consumer';
import { USER_EVENT_SEEN, USER_TOPIC } from '../constants/user.constants';
import {
  USER_EFFECTS,
  type UserEffect,
} from '../constants/user-effects.constants';
import { UserProjectionService } from '../services/user-projection.service';

/**
 * The durable consumers of user events (outbox → broker → here): one
 * key_shared subscription, keyed by user id, for each effect
 * (user-effects.constants.ts), each applied once per envelope id; a legacy
 * type name is applied as its current name. The effects are
 * UserProjectionService's; ephemeral realtime pushes stay in-process
 * (UserEventHandlers).
 */
@Injectable()
export class UserProcessor implements OnModuleInit, OnModuleDestroy {
  private subscriptions: ConsumerHandle[] = [];

  private readonly logger = createLogger('user');

  constructor(
    private readonly consumer: EventConsumer,
    private readonly projection: UserProjectionService,
  ) {}

  onModuleInit(): void {
    this.subscriptions = (Object.keys(USER_EFFECTS) as UserEffect[]).map(
      (effect) =>
        this.consumer.start<Partial<UserEventData>>({
          topic: USER_TOPIC,
          subscription: USER_EFFECTS[effect],
          type: 'key_shared',
          start: 'retained',
          module: 'user',
          handle: (event) => this.handle(effect, event),
        }),
    );
  }

  async onModuleDestroy() {
    await Promise.all(this.subscriptions.map((s) => s.close()));
  }

  private async handle(
    effect: UserEffect,
    { data, envelope, tenantId }: ConsumedEvent<Partial<UserEventData>>,
  ): Promise<void> {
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
    await this.consumer.once(USER_EVENT_SEEN.global(effect, envelope.id), () =>
      this.projection.apply(
        effect,
        canonicalEventType(envelope.type),
        tenantId,
        userId,
      ),
    );
  }
}
