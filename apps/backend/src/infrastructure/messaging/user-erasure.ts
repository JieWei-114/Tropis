import {
  canonicalEventType,
  EVENT_TYPES,
  USER_EVENTS_TOPIC,
  type UserErasedData,
} from '@tropis/contracts-events';
import type { TenantId } from '../../kernel/keyspace';
import { CapabilityDisabledError } from '../capability';
import type { ConsumedEvent } from './event-decoder';
import { EventHandler } from './event-handler.decorator';
import { PoisonMessageError } from './messaging.port';

export type UserErasedEvent = ConsumedEvent<Partial<UserErasedData>>;

/**
 * The @EventHandler of a unit that keeps data about people and deletes one
 * person's when they are erased, on a subscription of its own. The method
 * hands the event to eraseUserOf().
 */
export const OnUserErased = (module: string, subscription: string) =>
  EventHandler({
    topic: USER_EVENTS_TOPIC,
    subscription,
    type: 'key_shared',
    // A person erased before this unit first subscribed counts too.
    start: 'retained',
    module,
  });

/**
 * Runs `erase` when the event is an erasure, and for no other user event.
 * `erase` must be safe to repeat: it is called again while its store is down or
 * throws WorkInProgressError, for as long as that takes, and a bounded number
 * of times after any other failure, before the event is dead-lettered. A store
 * that is switched off holds nothing to delete.
 */
export async function eraseUserOf(
  { data, envelope, tenantId }: UserErasedEvent,
  erase: (tenantId: TenantId, userId: string) => Promise<void>,
): Promise<void> {
  if (canonicalEventType(envelope.type) !== EVENT_TYPES.USER_ERASED) return;
  const userId = data.userId || envelope.subject;
  // Dead-lettered, not acked: an erasure nobody can carry out is an alert.
  if (!userId) throw new PoisonMessageError('No user to erase');
  try {
    await erase(tenantId, userId);
  } catch (err) {
    if (!(err instanceof CapabilityDisabledError)) throw err;
  }
}
