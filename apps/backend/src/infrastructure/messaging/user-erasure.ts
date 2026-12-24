import {
  canonicalEventType,
  EVENT_TYPES,
  USER_EVENTS_TOPIC,
  type UserErasedData,
} from '@tropis/contracts-events';
import type { TenantId } from '../../kernel/keyspace';
import { CapabilityDisabledError } from '../capability';
import { PoisonMessageError } from './messaging.port';
import type { ConsumerHandle, EventConsumer } from './event-consumer';

/**
 * Runs `erase` for every identity.user.erased event, on a subscription of the
 * caller's own: how a unit that keeps data about people deletes one person's.
 * `erase` must be safe to repeat, since a failure is redelivered until it
 * succeeds; a store that is switched off holds nothing to delete.
 */
export function onUserErased(
  consumer: EventConsumer,
  module: string,
  subscription: string,
  erase: (tenantId: TenantId, userId: string) => Promise<void>,
): ConsumerHandle {
  return consumer.start<Partial<UserErasedData>>({
    topic: USER_EVENTS_TOPIC,
    subscription,
    type: 'key_shared',
    // A person erased before this unit first subscribed counts too.
    start: 'retained',
    module,
    handle: async ({ data, envelope, tenantId }) => {
      if (canonicalEventType(envelope.type) !== EVENT_TYPES.USER_ERASED) return;
      const userId = data.userId || envelope.subject;
      // Dead-lettered, not acked: an erasure nobody can carry out is an alert.
      if (!userId) throw new PoisonMessageError('No user to erase');
      try {
        await erase(tenantId, userId);
      } catch (err) {
        if (!(err instanceof CapabilityDisabledError)) throw err;
      }
    },
  });
}
