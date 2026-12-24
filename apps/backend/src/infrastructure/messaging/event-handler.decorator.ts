import { SetMetadata } from '@nestjs/common';
import type { TenantId } from '../../kernel/keyspace';
import type { ConsumerTarget } from './consumer-runtime';
import type { ConsumedEvent } from './event-decoder';

export const EVENT_HANDLER_METADATA = 'tropis:event-handler';

export interface EventHandlerOptions extends ConsumerTarget {
  /**
   * Also take events that belong to no tenant; the handler gets them with a
   * null tenantId. Without it such an event is poison, as one that lost its
   * tenant would be.
   */
  platform?: boolean;
}

type Handler<Tenant extends TenantId | null> = (
  event: ConsumedEvent<never, Tenant>,
) => Promise<void>;

/**
 * Marks a method as the consumer of a subscription (or of several: one per
 * argument). The worker role finds it and runs it for every event, decoded
 * and inside its tenant: resolving acks, throwing retries or dead-letters as
 * the delivery contract classifies the error (messaging.port.ts). A delivery
 * can repeat, so an effect that must not is wrapped in Idempotency.once().
 */
export function EventHandler<const O extends EventHandlerOptions>(
  ...options: [O, ...O[]]
) {
  return <
    M extends Handler<
      O extends { platform: true } ? TenantId | null : TenantId
    >,
  >(
    target: object,
    key: string | symbol,
    descriptor: TypedPropertyDescriptor<M>,
  ): void => {
    SetMetadata(EVENT_HANDLER_METADATA, options)(target, key, descriptor);
  };
}

/** A class whose handlers run only under a condition. */
export interface ConditionalConsumer {
  /**
   * Asked once before its handlers subscribe; false leaves them off for the
   * life of the process. A rejection means "not yet": it is logged and asked
   * again with a capped backoff, and the rest of the worker runs meanwhile.
   */
  shouldConsume(): boolean | Promise<boolean>;
}
