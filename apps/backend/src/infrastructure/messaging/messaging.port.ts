import type { EventEnvelope } from '@tropis/contracts-events';
import type { TenantId } from '../../kernel/keyspace';
import type { HealthCheckable } from '../capability';

/**
 * Messaging — publish/subscribe over a broker.
 *
 * Business code injects MESSAGING and codes against MessagingPort, never
 * against a concrete client. Topics are logical names (`user-events`); each
 * adapter maps them to its own naming. The interface covers what consumers
 * use: publish, and subscription-based consume with ack-on-success and
 * classified retry on failure. Consumers are @EventHandler methods
 * (event-handler.decorator.ts), which adds the decoding and tenant rules.
 *
 * Delivery contract shared by every adapter (messaging.delivery.ts runs it):
 *   - a subscriber settles up to `concurrency` messages at once
 *     (SubscribeOptions); messages of one ordering key are settled one at a
 *     time in delivery order: a failed message is retried in place, so no
 *     later message of its key is handled before it is settled. `shared`
 *     has no ordering key (every message runs in parallel), `exclusive` and
 *     `failover` order the whole stream. Kafka settles partitions in
 *     parallel and each partition in order, so its parallelism is bounded
 *     by the partitions it is assigned;
 *   - a handler that resolves acks the message;
 *   - a handler that throws a poison failure (PoisonMessageError, or an
 *     error classifyFailure() calls permanent: validation, a missing tenant)
 *     dead-letters it at once: retrying cannot fix it;
 *   - a handler that throws an infra failure (a dependency unreachable,
 *     see isInfraFailure) or RetryLaterError is retried with capped backoff
 *     for as long as it takes, without spending a redelivery: an outage
 *     pauses the subscription instead of filling the DLQ. So is a
 *     WorkInProgressError: a store is still busy with what it was asked;
 *   - any other failure is retried after an exponentially growing delay, up
 *     to a bounded number of redeliveries, after which the message goes to
 *     `<topic>-DLQ` with the name of the subscription that gave it up
 *     (DEAD_LETTER_OWNER), where it is kept until an operator redrives it;
 *   - an attempt still running after MESSAGING_HANDLER_TIMEOUT_MS is
 *     abandoned: the AbortSignal the handler got is aborted and the attempt
 *     counts as failed;
 *   - a message whose consumer goes away before settling it (closed during
 *     a retry, or the process died) is redelivered by the broker;
 *   - a new subscription starts at the messages published after subscribe()
 *     resolves (it does not replay history).
 *
 * Every message is described by an event envelope (CloudEvents 1.0, see
 * packages/contracts-events/src/envelope.ts) and carries W3C Trace Context;
 * messaging.envelope.ts does both for every adapter. The body on the wire is
 * the published payload unchanged.
 *
 * Adapters live in adapters/<technology>/ and are selected by
 * MESSAGING_ADAPTER in messaging.module.ts.
 */
export const MESSAGING = Symbol('MESSAGING');

/**
 * Longest one handler attempt may run. The attempt is then abandoned (its
 * AbortSignal aborted) and counts as failed. Anything an attempt holds for
 * its duration (a dedup claim) must outlive it, so a retry of an abandoned
 * attempt finds the claim still taken instead of running alongside it
 * (asserted in idempotency.ts).
 */
export const MESSAGING_HANDLER_TIMEOUT_MS = 20_000;

/**
 * Longest a publish waits for the broker before it fails. Below the outbox
 * relay's own publish timeout (asserted in outbox.constants.ts), so the
 * broker client gives up first and the relay sees the broker's error.
 */
export const MESSAGING_PUBLISH_TIMEOUT_MS = 20_000;

/**
 * A message that no retry can handle (a body that is not what the topic
 * carries, an envelope without a tenant): it is dead-lettered at once.
 */
export class PoisonMessageError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PoisonMessageError';
  }
}

/**
 * The message cannot be handled yet for a reason that resolves on its own
 * (another attempt still holds its claim): it is retried without spending
 * a redelivery.
 */
export class RetryLaterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RetryLaterError';
  }
}

/** Envelope attributes a publisher may set; the rest are derived. */
export interface EventAttributes {
  /** Stable across retries of the same event, so consumers can dedup. */
  id?: string;
  /** `<domain>.<entity>.<past-tense>`. */
  type?: string;
  subject?: string;
  schemaVersion?: string;
  source?: string;
  /** When the event happened (ISO 8601 UTC); the publish time when unset. */
  time?: string;
}

export interface PublishOptions {
  /** Optional string metadata attached to the message (broker headers/properties). */
  properties?: Record<string, string>;
  /**
   * Envelope attributes. Unset ones default: a new id, the publish time and
   * EVENT_TYPES.MESSAGE_PUBLISHED.
   */
  event?: EventAttributes;
  /**
   * Ordering key (the outbox passes the aggregate id). Messages with one key
   * reach a `key_shared` subscriber in publish order, one at a time: Pulsar
   * routes by it, Kafka partitions by it.
   */
  key?: string;
}

export interface SubscribeOptions {
  /**
   * 'shared'     — competing consumers, per-message load balancing (default);
   *                no ordering between messages.
   * 'key_shared' — competing consumers, but all messages of one key go to
   *                one consumer in order; use it for projections that must
   *                not apply an older event after a newer one.
   * 'exclusive'  — single consumer owns the subscription.
   * 'failover'   — one active consumer, others on standby.
   */
  type?: 'shared' | 'key_shared' | 'exclusive' | 'failover';
  /**
   * Where a subscription begins the first time it exists; an existing one goes
   * on where it was.
   * 'new'      — messages published from now on (default).
   * 'retained' — everything the broker still holds. For a consumer that must
   *              not miss what was published before it first ran, and whose
   *              effect is safe to repeat.
   */
  start?: 'new' | 'retained';
  /**
   * Messages settled at once by this subscriber (see the delivery
   * contract); the adapter's MESSAGING_CONSUMER_CONCURRENCY when unset. A
   * handler that holds a scarce resource per message (a pool connection)
   * sizes it against that resource.
   */
  concurrency?: number;
}

export interface MessageSubscription {
  /** Stops the receive loop and closes the underlying consumer. */
  close(): Promise<void>;
  /**
   * Settles when the subscription stops receiving on its own (the consumer
   * crashed or its receive loop failed), never after close(). The caller
   * subscribes again.
   */
  readonly stopped?: Promise<unknown>;
}

/**
 * Handler contract: resolve = ack, throw/reject = retry or dead-letter, as
 * the delivery contract above classifies the error. `data` is the message
 * body as published; `envelope` describes it (its `data` is the decoded
 * body). `signal` aborts when the attempt is abandoned (handler timeout);
 * work that can stop early should honour it.
 */
export type MessageHandler = (
  data: Buffer,
  envelope: EventEnvelope,
  signal: AbortSignal,
) => Promise<void> | void;

/** A message a subscription gave up on; never its body, which holds people's data. */
export interface DeadMessage {
  /** Of the dead letter; two of them can carry one event. */
  id: string;
  topic: string;
  /** Who gave it up; empty when the broker's own policy moved it. */
  subscription: string;
  eventId: string;
  eventType: string;
  tenantId: string;
  /** Why it was dead-lettered: `poison` or `exhausted`; empty as `subscription`. */
  reason: string;
  error: string;
  /** How often it was tried; 0 when that was not recorded. */
  attempts: number;
  failedAt: Date;
}

export interface DeadMessages {
  messages: DeadMessage[];
  /** There are others, or not all could be read in DEAD_LETTER_BUDGET_MS. */
  more: boolean;
}

export interface RedriveSelection {
  /** Only what this subscription gave up on. */
  subscription?: string;
  /** Only the dead letter with this id (DeadMessage.id). */
  id?: string;
}

export interface MessagingPort {
  /**
   * Publish a payload to a topic, for `tenantId`; null for an event that
   * belongs to no tenant (its consumers must take platform events). Objects are JSON-serialized; Buffers are
   * sent as-is. Producers/connections are managed (and cached) by the adapter.
   */
  publish(
    tenantId: TenantId | null,
    topic: string,
    payload: Buffer | object,
    opts?: PublishOptions,
  ): Promise<void>;

  /**
   * Subscribe to a topic and process its messages with bounded,
   * key-ordered concurrency (see the delivery contract). The handler
   * resolving acks the message; throwing retries or dead-letters it (see
   * the delivery contract).
   */
  subscribe(
    topic: string,
    subscription: string,
    handler: MessageHandler,
    opts?: SubscribeOptions,
  ): Promise<MessageSubscription>;

  /**
   * Operator action: up to `limit` messages `subscription` gave up on (any
   * subscription, when undefined), oldest first. They stay there. One that does
   * not say who gave it up (the broker's own policy moved it) is listed for
   * every subscription.
   */
  deadMessages(
    topic: string,
    subscription: string | undefined,
    limit: number,
  ): Promise<DeadMessages>;

  /**
   * Operator action: publishes the oldest `count` of `which` to the topic
   * again, as they were first sent, and drops each from the dead letters once
   * it is published. A crash in between sends one twice, never loses one;
   * consumers dedup on the event id. Only the subscription that gave a message
   * up handles it (REDRIVE_TARGET): the others are done with it, and may have
   * forgotten its id since. Returns how many were sent.
   */
  redriveDeadMessages(
    topic: string,
    which: RedriveSelection,
    count: number,
  ): Promise<number>;

  /** Closes all producers/consumers created through this port. */
  close(): Promise<void>;
}

/** What every adapter implements: the port plus a health probe. */
export interface MessagingAdapter extends MessagingPort, HealthCheckable {}

/** Redelivery policy shared by the adapters. */
export interface RedeliveryOptions {
  /** Redeliveries after the first failed attempt before dead-lettering. */
  maxRedeliveries: number;
  /**
   * Delay before the first redelivery; each later one doubles it. Retries
   * that spend no redelivery (infra failures) back off the same way.
   */
  redeliveryDelayMs: number;
  /** Ceiling of the doubled delay; the delay stays fixed when unset. */
  maxRedeliveryDelayMs?: number;
}

/**
 * About three minutes of retries (1+2+4+8+16 s, then 30 s each) before a
 * message that keeps failing is dead-lettered. A dependency outage does not
 * spend these: it is retried every 30 s at most until the dependency is
 * back.
 */
export const DEFAULT_REDELIVERY: RedeliveryOptions = {
  maxRedeliveries: 10,
  redeliveryDelayMs: 1_000,
  maxRedeliveryDelayMs: 30_000,
};

/** Delay before redelivery number `redelivery` (0 = the first). */
export function redeliveryDelay(
  options: RedeliveryOptions,
  redelivery: number,
): number {
  const ceiling = options.maxRedeliveryDelayMs ?? options.redeliveryDelayMs;
  const delay = options.redeliveryDelayMs * 2 ** Math.max(0, redelivery);
  return Math.min(Math.max(ceiling, options.redeliveryDelayMs), delay);
}

export const deadLetterTopic = (topic: string): string => `${topic}-DLQ`;

/**
 * The one subscription that keeps the messages of a deadLetterTopic(topic).
 * One for all consumers of the topic: a subscription each would keep a copy of
 * every dead letter for consumers that never failed it. It exists from the
 * first subscribe, so nothing dead-lettered before an operator looks is lost;
 * deadMessages() and redriveDeadMessages() read it.
 */
export const DEAD_LETTER_SUBSCRIPTION = 'dead-letters';

/** The property of a dead letter that names the subscription that gave it up. */
export const DEAD_LETTER_OWNER = 'x-dlq-subscription';

/** The property of a dead letter that says how often it was tried. */
export const DEAD_LETTER_ATTEMPTS = 'x-dlq-attempts';

/**
 * The property of a redriven message that names the one subscription it is
 * for; every other one acks it unhandled (consumeEnveloped).
 */
export const REDRIVE_TARGET = 'x-redrive-subscription';

/** Longest an operator action reads the dead letters of a topic. */
export const DEAD_LETTER_BUDGET_MS = 7_000;

/** Whether a dead letter is `subscription`'s; one without a name is anybody's. */
export function isDeadLetterOf(
  subscription: string | undefined,
  properties: Record<string, string>,
): boolean {
  const owner = properties[DEAD_LETTER_OWNER];
  return !owner || !subscription || owner === subscription;
}

/** What dead-lettering added to a message: an adapter, or Pulsar's own policy. */
const DEAD_LETTER_PROPERTY =
  /^(x-dlq-.*|REAL_TOPIC|REAL_SUBSCRIPTION|ORIGIN_MESSAGE_ID)$/;

/** The properties a dead letter is sent again with: its own, and whom it is for. */
export function redriveProperties(
  properties: Record<string, string>,
): Record<string, string> {
  const own = Object.fromEntries(
    Object.entries(properties).filter(
      ([name]) => !DEAD_LETTER_PROPERTY.test(name) && name !== REDRIVE_TARGET,
    ),
  );
  const owner = properties[DEAD_LETTER_OWNER];
  return owner ? { ...own, [REDRIVE_TARGET]: owner } : own;
}

export const MESSAGING_ADAPTERS = ['pulsar', 'kafka', 'disabled'] as const;
export type MessagingAdapterName = (typeof MESSAGING_ADAPTERS)[number];
