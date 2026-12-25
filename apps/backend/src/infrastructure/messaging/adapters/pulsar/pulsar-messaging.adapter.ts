import type { TenantId } from '../../../../kernel/keyspace';
import { OnModuleDestroy } from '@nestjs/common';
import type Pulsar from 'pulsar-client';
import { AppError } from '../../../../kernel/errors';
import { createLogger } from '../../../../kernel/observability/logger';
import {
  CapabilityUnavailableError,
  PermanentFailureError,
  probeCapability,
  type CapabilityHealth,
} from '../../../capability';
import {
  DEAD_LETTER_ATTEMPTS,
  DEAD_LETTER_BUDGET_MS,
  DEAD_LETTER_OWNER,
  DEAD_LETTER_SUBSCRIPTION,
  deadLetterTopic,
  DEFAULT_REDELIVERY,
  isDeadLetterOf,
  MESSAGING_PUBLISH_TIMEOUT_MS,
  redriveProperties,
  type DeadMessage,
  type DeadMessages,
  type MessagingAdapter,
  type MessageHandler,
  type MessageSubscription,
  type PublishOptions,
  type RedeliveryOptions,
  type RedriveSelection,
  type SubscribeOptions,
} from '../../messaging.port';
import {
  consumeEnveloped,
  tenantOf,
  describeDeadLetter,
  destinationName,
  publishEnveloped,
} from '../../messaging.envelope';
import { deliver, SubscriptionProgress } from '../../messaging.delivery';
import {
  DEFAULT_CONSUMER_CONCURRENCY,
  CONSUMER_WINDOW_FACTOR,
  KeyedLimiter,
} from '../../messaging.concurrency';
import { consumerLabels, consumerMetrics } from '../../messaging.metrics';
import { PulsarProbe } from '../../../connections/pulsar/pulsar.probe';

export interface PulsarMessagingOptions {
  /**
   * `tenant/namespace` the logical topics live in (PULSAR_NAMESPACE). One
   * per environment, so deployments that share a cluster never read each
   * other's events.
   */
  namespace: string;
  redelivery?: RedeliveryOptions;
  /** Defaults to MESSAGING_HANDLER_TIMEOUT_MS; shorter only in tests. */
  handlerTimeoutMs?: number;
  /** Messages settled at once per subscription (MESSAGING_CONSUMER_CONCURRENCY). */
  concurrency?: number;
}

const NAMESPACE_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * A logical topic (`user-events`) as a Pulsar topic name in `namespace`; a
 * name that is already fully qualified (`persistent://…`) is used as it is.
 */
export function toPulsarTopic(topic: string, namespace: string): string {
  return topic.includes('://') ? topic : `persistent://${namespace}/${topic}`;
}

/**
 * Client errors that mean the broker is unreachable, not ready or does not let
 * this role in (an expired token, a grant that is missing), not that
 * the message was rejected. They surface as CapabilityUnavailableError, so
 * the outbox relay and consumers retry them without spending attempts. The
 * native client reports its result code in the message text.
 */
const UNAVAILABLE =
  /\b(TimeOut|ConnectError|NotConnected|Disconnected|ServiceUnitNotReady|BrokerNotAvailable|BrokerMetadataError|LookupError|RetryableError|TooManyLookupRequestException|ProducerQueueIsFull|ProducerBlockedQuotaExceeded\w*|AuthenticationError|AuthorizationError)\b/;

/**
 * Client errors that reject the message itself: sending it again gets the
 * same answer, so the outbox moves the row to DEAD at once instead of
 * spending its retries.
 */
const REJECTED =
  /\b(MessageTooBig|InvalidMessage|IncompatibleSchema|ChecksumError)\b/;

/** Errors after which a cached producer can never send again. */
const PRODUCER_DEAD =
  /\b(AlreadyClosed|ProducerClosed|ProducerFenced|TopicTerminated)\b/;

/** receive(timeout) rejects with this when nothing arrived in time. */
const NOTHING_RECEIVED = /TimeOut/;

/**
 * How long to wait for a dead letter: the first covers opening the
 * subscription, after which the broker pushes what it holds.
 */
const FIRST_DEAD_LETTER_MS = 3_000;
const NEXT_DEAD_LETTER_MS = 500;

/** Another consumer holds the subscription: an operator reads the dead letters. */
const BUSY = /\bConsumerBusy\b/;
const BUSY_RETRY_MS = 250;

export function pulsarFailure(err: unknown): unknown {
  const message = err instanceof Error ? err.message : String(err);
  if (UNAVAILABLE.test(message)) {
    return new CapabilityUnavailableError('messaging', { cause: err });
  }
  if (REJECTED.test(message)) {
    return new PermanentFailureError(
      `Pulsar rejected the message: ${message}`,
      {
        cause: err,
      },
    );
  }
  return err;
}

const SUBSCRIPTION_TYPE_MAP: Record<
  NonNullable<SubscribeOptions['type']>,
  Pulsar.SubscriptionType
> = {
  shared: 'Shared',
  key_shared: 'KeyShared',
  exclusive: 'Exclusive',
  failover: 'Failover',
};

/**
 * MessagingPort adapter backed by the Pulsar client. PulsarConnectionModule
 * owns the client lifecycle and graceful shutdown; this adapter owns only
 * producers and the consumers it created.
 *
 * - Logical topics map to `persistent://<PULSAR_NAMESPACE>/<topic>`, their
 *   dead-letter topic to `<that>-DLQ`.
 * - Producers are created lazily and cached per topic, with key-based
 *   batching so batched messages keep their ordering key. A send gives up
 *   after MESSAGING_PUBLISH_TIMEOUT_MS; a producer that can never send again
 *   (closed, fenced, topic terminated) is dropped from the cache. Broker
 *   connectivity errors are raised as CapabilityUnavailableError.
 * - A published key becomes the partition and ordering key; a `key_shared`
 *   subscription delivers each key to one consumer, in order.
 * - subscribe() runs a receive loop per subscription that settles up to
 *   `concurrency` messages at once through deliver()
 *   (messaging.delivery.ts), one at a time per ordering key (KeyedLimiter:
 *   the partition key under `key_shared`, none under `shared`, one for the
 *   whole stream under `exclusive`/`failover`). Retries happen in place, so
 *   a key's later messages wait for it; a poison or exhausted message is published to
 *   `<topic>-DLQ` with the subscription's name (its one subscription,
 *   DEAD_LETTER_SUBSCRIPTION, is created at subscribe, so it keeps every dead
 *   letter) and then acked.
 *   There is no ack timeout: the handler timeout bounds an attempt, and a
 *   message whose consumer goes away unacked is redelivered by the broker.
 *   The broker's own dead-letter policy stays as a backstop for a message
 *   that keeps killing the process before it can be settled.
 * - a receive failure closes the consumer and settles `stopped`, so the
 *   owner subscribes again.
 * - The envelope attributes and trace context travel as message properties
 *   (messaging.envelope.ts) and are copied to the DLQ with the message.
 */
export class PulsarMessagingAdapter
  implements MessagingAdapter, OnModuleDestroy
{
  private readonly logger = createLogger('messaging');
  private readonly producers = new Map<string, Promise<Pulsar.Producer>>();
  private readonly probe: PulsarProbe;
  private readonly namespace: string;
  private readonly redelivery: RedeliveryOptions;
  private readonly handlerTimeoutMs?: number;
  private readonly concurrency: number;

  constructor(
    private readonly pulsar: Pulsar.Client,
    options: PulsarMessagingOptions,
  ) {
    if (!NAMESPACE_PATTERN.test(options.namespace)) {
      throw new Error(
        `PULSAR_NAMESPACE must be "<tenant>/<namespace>", got ${JSON.stringify(options.namespace)}`,
      );
    }
    this.namespace = options.namespace;
    this.redelivery = options.redelivery ?? DEFAULT_REDELIVERY;
    this.handlerTimeoutMs = options.handlerTimeoutMs;
    this.concurrency = options.concurrency ?? DEFAULT_CONSUMER_CONCURRENCY;
    this.probe = new PulsarProbe(pulsar, this.namespace);
  }

  /** `topic` as this adapter names it on the broker. */
  topicName(topic: string): string {
    return toPulsarTopic(topic, this.namespace);
  }

  async publish(
    tenantId: TenantId | null,
    topic: string,
    payload: Buffer | object,
    opts?: PublishOptions,
  ): Promise<void> {
    await publishEnveloped(
      'pulsar',
      tenantId,
      topic,
      payload,
      opts,
      (message) =>
        this.send(topic, {
          data: message.data,
          properties: message.properties,
          ...(opts?.key
            ? { partitionKey: opts.key, orderingKey: opts.key }
            : {}),
        }),
    );
  }

  async subscribe(
    topic: string,
    subscription: string,
    handler: MessageHandler,
    opts?: SubscribeOptions,
  ): Promise<MessageSubscription> {
    const dlqTopic = this.topicName(deadLetterTopic(topic));
    const type = opts?.type ?? 'shared';
    // The dead-letter subscription must exist before the first dead letter:
    // a topic without a subscription retains nothing.
    await this.ensureSubscription(dlqTopic, DEAD_LETTER_SUBSCRIPTION);
    const consumer = await this.pulsar.subscribe({
      topic: this.topicName(topic),
      subscription,
      subscriptionType: SUBSCRIPTION_TYPE_MAP[type],
      subscriptionInitialPosition:
        opts?.start === 'retained' ? 'Earliest' : 'Latest',
      // Backstop only: deliver() settles every message it receives, so the
      // broker redelivers a message only when its consumer went away
      // unacked. One that keeps taking the process down with it is
      // dead-lettered here after maxRedeliveries such restarts.
      deadLetterPolicy: {
        maxRedeliverCount: this.redelivery.maxRedeliveries,
        deadLetterTopic: dlqTopic,
        initialSubscriptionName: DEAD_LETTER_SUBSCRIPTION,
      },
    });

    const labels = consumerLabels(
      'pulsar',
      destinationName(topic),
      subscription,
    );
    const fields = {
      'messaging.system': 'pulsar',
      'messaging.destination.name': topic,
      'messaging.consumer.group.name': subscription,
    };
    const closing = new AbortController();
    const concurrency = opts?.concurrency ?? this.concurrency;
    const limiter = new KeyedLimiter(
      concurrency,
      concurrency * CONSUMER_WINDOW_FACTOR,
    );
    const progress = new SubscriptionProgress();
    let sequence = 0;
    const orderingKey = (msg: Pulsar.Message): string => {
      if (type === 'shared') return String((sequence += 1));
      if (type === 'key_shared') return msg.getPartitionKey() ?? '';
      return '';
    };
    const metrics = consumerMetrics();
    let reportStopped: (err: unknown) => void = () => undefined;
    const stopped = new Promise<unknown>((resolve) => {
      reportStopped = resolve;
    });

    const settle = async (msg: Pulsar.Message) => {
      const outcome = await deliver({
        progress,
        attempt: (signal) =>
          consumeEnveloped(
            'pulsar',
            topic,
            subscription,
            msg.getData(),
            msg.getProperties(),
            handler,
            signal,
          ),
        redelivery: this.redelivery,
        handlerTimeoutMs: this.handlerTimeoutMs,
        closed: closing.signal,
        labels,
        fields: {
          ...fields,
          'messaging.message.id': msg.getMessageId().toString(),
        },
      });
      if (outcome.kind === 'closed') return;
      if (outcome.kind === 'dead-letter') {
        const sent = await this.deadLetter(
          dlqTopic,
          topic,
          subscription,
          msg,
          outcome,
          closing.signal,
        );
        if (!sent) return;
        consumerMetrics().deadLettered.inc(labels);
      }
      await consumer.acknowledge(msg);
    };

    const loop = (async () => {
      while (!closing.signal.aborted) {
        await limiter.acquire();
        if (closing.signal.aborted) return;
        let msg: Pulsar.Message;
        try {
          msg = await consumer.receive();
        } catch (err) {
          // receive() rejects when the consumer is closed; anything else stops
          // this subscription, and its owner subscribes again.
          if (closing.signal.aborted) return;
          closing.abort();
          this.logger.warn(
            'receive-failed',
            'Message receive failed; the subscription stops and is resubscribed',
            fields,
            err,
          );
          await limiter.drain();
          await consumer.close().catch(() => undefined);
          reportStopped(err);
          return;
        }
        metrics.inFlight.inc(labels);
        void limiter
          .run(
            orderingKey(msg),
            () => {
              const published = msg.getPublishTimestamp();
              if (published > 0) {
                metrics.lag.observe(
                  labels,
                  Math.max(0, (Date.now() - published) / 1000),
                );
              }
              return settle(msg);
            },
            tenantOf(msg.getProperties()),
          )
          .catch((err: unknown) =>
            this.logger.warn(
              'ack-failed',
              'Message not acked; the broker redelivers it when the consumer reconnects',
              fields,
              err,
            ),
          )
          .finally(() => metrics.inFlight.dec(labels));
      }
    })();

    return {
      stopped,
      close: async () => {
        // Attempts in flight finish and are acked before the consumer
        // closes; a message waiting to be retried, or queued behind one of
        // its key, is left unacked, so the broker redelivers it to another
        // consumer.
        closing.abort();
        limiter.releaseWaiters();
        await limiter.drain();
        await consumer.close().catch(() => undefined);
        await loop;
      },
    };
  }

  /**
   * Publishes `msg` to the dead-letter topic with why it got there, waiting
   * out a broker outage. False when the subscription closed first (the
   * message stays unacked and is redelivered).
   */
  private async deadLetter(
    dlqTopic: string,
    sourceTopic: string,
    subscription: string,
    msg: Pulsar.Message,
    outcome: {
      reason: 'poison' | 'exhausted';
      error: unknown;
      attempts: number;
    },
    closed: AbortSignal,
  ): Promise<boolean> {
    const fields = {
      'messaging.system': 'pulsar',
      'messaging.destination.name': sourceTopic,
      'messaging.consumer.group.name': subscription,
      'messaging.dlq.name': dlqTopic,
      'messaging.dlq.reason': outcome.reason,
      'messaging.message.id': msg.getMessageId().toString(),
    };
    this.logger.error(
      'message-dead-lettered',
      outcome.reason === 'poison'
        ? 'Message can never be handled (poison); routing it to the dead-letter topic'
        : 'Message handler failed after all redeliveries; routing it to the dead-letter topic',
      outcome.error,
      fields,
    );
    const key = msg.getPartitionKey();
    for (let wait = this.redelivery.redeliveryDelayMs; ; ) {
      try {
        await this.send(dlqTopic, {
          data: msg.getData(),
          properties: {
            ...msg.getProperties(),
            'x-dlq-original-topic': this.topicName(sourceTopic),
            'x-dlq-original-message-id': msg.getMessageId().toString(),
            [DEAD_LETTER_OWNER]: subscription,
            'x-dlq-reason': outcome.reason,
            [DEAD_LETTER_ATTEMPTS]: String(outcome.attempts),
            'x-dlq-error':
              outcome.error instanceof Error
                ? outcome.error.message
                : String(outcome.error),
          },
          ...(key ? { partitionKey: key, orderingKey: key } : {}),
        });
        return true;
      } catch (err) {
        this.logger.warn(
          'dead-letter-publish-failed',
          'Dead-letter publish failed; retrying',
          fields,
          err,
        );
        if (closed.aborted) return false;
        await new Promise((r) => setTimeout(r, wait));
        if (closed.aborted) return false;
        wait = Math.min(
          wait * 2,
          this.redelivery.maxRedeliveryDelayMs ?? wait * 2,
        );
      }
    }
  }

  async deadMessages(
    topic: string,
    subscription: string | undefined,
    limit: number,
  ): Promise<DeadMessages> {
    const messages: DeadMessage[] = [];
    // Never acked: closing the consumer hands them all back. One beyond the
    // limit tells whether there are more.
    const all = await this.eachDeadLetter(topic, (msg) => {
      const properties = msg.getProperties();
      if (!isDeadLetterOf(subscription, properties)) return true;
      if (messages.length === limit) return false;
      messages.push(
        describeDeadLetter(topic, {
          id: msg.getMessageId().toString(),
          data: msg.getData(),
          properties,
          failedAt: new Date(msg.getPublishTimestamp()),
        }),
      );
      return true;
    });
    return { messages, more: !all };
  }

  async redriveDeadMessages(
    topic: string,
    { subscription, id }: RedriveSelection,
    count: number,
  ): Promise<number> {
    const wanted = id ? 1 : count;
    let sent = 0;
    await this.eachDeadLetter(topic, async (msg, consumer) => {
      const properties = msg.getProperties();
      if (!isDeadLetterOf(subscription, properties)) return true;
      if (id && msg.getMessageId().toString() !== id) return true;
      const key = msg.getPartitionKey();
      await this.send(topic, {
        data: msg.getData(),
        properties: redriveProperties(properties),
        ...(key ? { partitionKey: key, orderingKey: key } : {}),
      });
      // Only once the broker has it again.
      await consumer.acknowledge(msg);
      sent += 1;
      return sent < wanted;
    });
    return sent;
  }

  /**
   * Shows `visit` the dead letters of a topic, oldest first and one at a time,
   * until it answers false, there are none left or DEAD_LETTER_BUDGET_MS is
   * over; true when it saw them all. What it does not ack is handed back when
   * the consumer closes.
   */
  private async eachDeadLetter(
    topic: string,
    visit: (
      msg: Pulsar.Message,
      consumer: Pulsar.Consumer,
    ) => boolean | Promise<boolean>,
  ): Promise<boolean> {
    const deadline = Date.now() + DEAD_LETTER_BUDGET_MS;
    const consumer = await this.openDeadLetters(topic, deadline);
    try {
      let wait = FIRST_DEAD_LETTER_MS;
      while (Date.now() < deadline) {
        let msg: Pulsar.Message;
        try {
          msg = await consumer.receive(wait);
        } catch (err) {
          if (NOTHING_RECEIVED.test(String(err))) return true;
          throw pulsarFailure(err);
        }
        wait = NEXT_DEAD_LETTER_MS;
        if (!(await visit(msg, consumer))) return false;
      }
      return false;
    } finally {
      await consumer.close().catch(() => undefined);
    }
  }

  /**
   * One reader at a time, in every process (`Exclusive`): two would share the
   * messages out, and each would show an operator a part as if it were all. The
   * next waits for its turn, which is a matter of seconds.
   */
  private async openDeadLetters(
    topic: string,
    deadline: number,
  ): Promise<Pulsar.Consumer> {
    for (;;) {
      try {
        return await this.pulsar.subscribe({
          topic: this.topicName(deadLetterTopic(topic)),
          subscription: DEAD_LETTER_SUBSCRIPTION,
          subscriptionType: 'Exclusive',
        });
      } catch (err) {
        if (!BUSY.test(String(err))) throw pulsarFailure(err);
        if (Date.now() + BUSY_RETRY_MS >= deadline) {
          throw new AppError('ABORTED', {
            detail: 'Somebody else is reading these dead letters; try again',
            cause: err,
          });
        }
        await new Promise((r) => setTimeout(r, BUSY_RETRY_MS));
      }
    }
  }

  /** Creates the durable subscription if it is missing, then lets go of it. */
  private async ensureSubscription(
    topic: string,
    subscription: string,
  ): Promise<void> {
    let consumer: Pulsar.Consumer;
    try {
      consumer = await this.pulsar.subscribe({
        topic,
        subscription,
        subscriptionType: 'Shared',
      });
    } catch (err) {
      // An operator is reading it, so it is there.
      if (BUSY.test(String(err))) return;
      throw err;
    }
    // close() keeps a durable subscription (only unsubscribe() deletes it).
    await consumer.close();
  }

  async close(): Promise<void> {
    const pending = [...this.producers.values()];
    this.producers.clear();
    await this.probe.close();
    await Promise.all(
      pending.map((p) =>
        p.then((producer) => producer.close()).catch(() => undefined),
      ),
    );
    // The Pulsar client itself is closed by PulsarConnectionModule.onApplicationShutdown,
    // which Nest runs after this hook.
  }

  async onModuleDestroy() {
    await this.close();
  }

  health(): Promise<CapabilityHealth> {
    return probeCapability('pulsar', () => this.probe.check());
  }

  private async send(
    topic: string,
    message: Pulsar.ProducerMessage,
  ): Promise<void> {
    const pending = this.getProducer(topic);
    try {
      const producer = await pending;
      await producer.send(message);
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      if (PRODUCER_DEAD.test(text) && this.producers.get(topic) === pending) {
        this.producers.delete(topic);
        void pending.then((p) => p.close()).catch(() => undefined);
        this.logger.warn(
          'producer-evicted',
          'Pulsar producer can no longer send; a new one is created on the next publish',
          { 'messaging.destination.name': topic },
          err,
        );
      }
      throw pulsarFailure(err);
    }
  }

  private getProducer(topic: string): Promise<Pulsar.Producer> {
    const existing = this.producers.get(topic);
    if (existing) return existing;
    const created = this.pulsar
      .createProducer({
        topic: this.topicName(topic),
        // Dead letters are stored one by one: an operator redrives some and
        // leaves others, and the broker drops a batch only once every message
        // in it is acknowledged.
        ...(topic.endsWith(deadLetterTopic(''))
          ? { batchingEnabled: false }
          : { batchingType: 'KeyBasedBatching' as const }),
        sendTimeoutMs: MESSAGING_PUBLISH_TIMEOUT_MS,
      })
      .catch((err) => {
        // Don't cache a failed producer — allow retry on the next publish.
        this.producers.delete(topic);
        throw err;
      });
    this.producers.set(topic, created);
    return created;
  }
}
