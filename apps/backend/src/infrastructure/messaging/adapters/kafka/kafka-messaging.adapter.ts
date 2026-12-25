import type { TenantId } from '../../../../kernel/keyspace';
import { OnModuleDestroy } from '@nestjs/common';
import { AppError } from '../../../../kernel/errors';
import { createLogger } from '../../../../kernel/observability/logger';
import {
  Kafka,
  logLevel,
  type Admin,
  type IHeaders,
  type KafkaConfig,
  type KafkaMessage,
  type LogEntry,
  type Producer,
} from 'kafkajs';
import {
  CapabilityUnavailableError,
  isInfraFailure,
  probeCapability,
  type CapabilityHealth,
} from '../../../capability';
import {
  DEAD_LETTER_ATTEMPTS,
  DEAD_LETTER_OWNER,
  deadLetterTopic,
  DEFAULT_REDELIVERY,
  MESSAGING_PUBLISH_TIMEOUT_MS,
  type DeadMessages,
  type MessagingAdapter,
  type MessageHandler,
  type MessageSubscription,
  type PublishOptions,
  type RedeliveryOptions,
  type SubscribeOptions,
} from '../../messaging.port';
import {
  consumeEnveloped,
  destinationName,
  headersToStrings,
  publishEnveloped,
} from '../../messaging.envelope';
import { deliver, SubscriptionProgress } from '../../messaging.delivery';
import { DEFAULT_CONSUMER_CONCURRENCY } from '../../messaging.concurrency';
import { consumerLabels, consumerMetrics } from '../../messaging.metrics';

export interface KafkaMessagingOptions {
  brokers: string[];
  clientId: string;
  redelivery?: RedeliveryOptions;
  /** Defaults to MESSAGING_HANDLER_TIMEOUT_MS; shorter only in tests. */
  handlerTimeoutMs?: number;
  /** Partitions settled at once per subscription (MESSAGING_CONSUMER_CONCURRENCY). */
  concurrency?: number;
}

/**
 * The consumer group that reads the dead-letter topic for a subscription. One
 * each costs nothing here: a group is an offset, not a copy.
 */
export const deadLetterGroup = (subscription: string): string =>
  `${subscription}-DLQ`;

const TOPIC_PATTERN = /^[A-Za-z0-9._-]{1,249}$/;

/**
 * A logical topic as a Kafka topic name: the name itself; a fully qualified
 * Pulsar-style name (`persistent://tenant/namespace/name`) becomes
 * `tenant.namespace.name`.
 */
export function toKafkaTopic(topic: string): string {
  const mapped = topic
    .replace(/^(non-)?persistent:\/\//, '')
    .replace(/\//g, '.');
  if (!TOPIC_PATTERN.test(mapped)) {
    throw new Error(
      `Topic ${JSON.stringify(topic)} is not a valid Kafka topic`,
    );
  }
  return mapped;
}

const ADMIN_RETRIES = 20;
const ADMIN_RETRY_DELAY_MS = 500;

/**
 * Retries errors Kafka marks retriable. The group coordinator answers
 * "not available" / "not the correct coordinator" while __consumer_offsets
 * is still being created, and a broker does not know, or does not lead yet, a
 * topic made a moment ago; the admin client does not retry those itself.
 */
async function retryRetriable<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      const retriable = (err as { retriable?: boolean }).retriable === true;
      if (!retriable || attempt >= ADMIN_RETRIES) throw err;
      await new Promise((r) => setTimeout(r, ADMIN_RETRY_DELAY_MS));
    }
  }
}

/**
 * How the producer's client gives up inside MESSAGING_PUBLISH_TIMEOUT_MS:
 * kafkajs applies its request timeout to each try and would otherwise go on
 * for minutes, sending an event the caller has long counted as failed.
 */
const PRODUCER_TRIES = 3;
const PRODUCER_RETRY_WAIT_MS = 500;
export const PRODUCER_REQUEST_TIMEOUT_MS =
  MESSAGING_PUBLISH_TIMEOUT_MS / PRODUCER_TRIES - 2 * PRODUCER_RETRY_WAIT_MS;
/** What the broker is given to replicate a record, less than the request. */
const PRODUCER_ACK_TIMEOUT_MS = PRODUCER_REQUEST_TIMEOUT_MS - 1_000;

/** Longest wait between heartbeats while a message waits to be retried. */
const RETRY_HEARTBEAT_MS = 3_000;

const kafkaLogger = createLogger('messaging');

/** Routes kafkajs log entries through the logger port. */
export function kafkaLogCreator(): (entry: LogEntry) => void {
  return ({ namespace, level, log }) => {
    const { message, ...extra } = log;
    const fields: Record<string, unknown> = { 'kafka.namespace': namespace };
    for (const [key, value] of Object.entries(extra)) {
      if (key !== 'timestamp') fields[key] = value;
    }
    if (level === logLevel.ERROR) {
      kafkaLogger.error('kafka-client', message, undefined, fields);
    } else if (level === logLevel.WARN) {
      kafkaLogger.warn('kafka-client', message, fields);
    } else {
      kafkaLogger.debug('kafka-client', message, fields);
    }
  };
}

/** A broker that is unreachable or not ready, as CapabilityUnavailableError. */
export function kafkaFailure(err: unknown): unknown {
  return (err as { retriable?: boolean } | null)?.retriable === true ||
    isInfraFailure(err)
    ? new CapabilityUnavailableError('messaging', { cause: err })
    : err;
}

class SubscriptionClosedError extends Error {
  constructor() {
    super('Subscription closed during redelivery');
  }
}

/**
 * MessagingPort adapter backed by kafkajs.
 *
 * Semantics, compared with the Pulsar adapter:
 * - subscription → consumer group. Kafka balances partitions, not messages:
 *   `shared` and `key_shared` consumers compete per partition, and
 *   `exclusive`/`failover` also map to a plain group (Kafka cannot refuse a
 *   second member). A published key is the record key, so one key stays on
 *   one partition and in order, which is what `key_shared` promises.
 * - a failed message is settled in place by deliver()
 *   (messaging.delivery.ts), as in the Pulsar adapter: retried with a
 *   doubling delay (heartbeating the group meanwhile so the member is not
 *   evicted), a dependency outage without spending redeliveries; a poison
 *   or exhausted message is published (value and headers, plus x-dlq-*
 *   headers) to `<topic>-DLQ` and committed. While a message is retrying
 *   its partition does not advance. Up to `concurrency` assigned partitions
 *   are settled at once, each in offset order, so parallelism is bounded by
 *   the partitions a member holds. The retry count lives in memory: if the
 *   process dies mid-retry the offset is uncommitted, the message is
 *   redelivered to another member and its count starts again.
 * - publish errors kafkajs marks retriable (a broker or coordinator that is
 *   unreachable or moving) surface as CapabilityUnavailableError.
 * - a new group starts at the end of the topic, pinned when subscribe()
 *   resolves (like a new Pulsar subscription at Latest), so messages
 *   published after subscribe() are never skipped while the group joins;
 *   with `start: 'retained'` it starts at the oldest record kept.
 * - topics (and their DLQ) are created on first use with broker defaults;
 *   the dead-letter group `<sub>-DLQ` is pinned to the DLQ
 *   end at subscribe, so it reads every message dead-lettered since.
 * - a consumer that crashes without restarting settles `stopped`.
 * - the envelope attributes and trace context travel as record headers
 *   (messaging.envelope.ts) and are copied to the DLQ record.
 */
export class KafkaMessagingAdapter
  implements MessagingAdapter, OnModuleDestroy
{
  private readonly logger = createLogger('messaging');
  /** The producer's and the admin's client. */
  private readonly kafka: Kafka;
  private readonly newClient: (config?: Partial<KafkaConfig>) => Kafka;
  private readonly redelivery: RedeliveryOptions;
  private readonly handlerTimeoutMs?: number;
  private readonly concurrency: number;
  private producer: Promise<Producer> | null = null;
  private admin: Promise<Admin> | null = null;
  private readonly knownTopics = new Map<string, Promise<void>>();
  private readonly subscriptions = new Set<MessageSubscription>();

  constructor(options: KafkaMessagingOptions) {
    this.newClient = (config) =>
      new Kafka({
        clientId: options.clientId,
        brokers: options.brokers,
        logLevel: logLevel.WARN,
        logCreator: kafkaLogCreator,
        ...config,
      });
    this.kafka = this.newClient({
      requestTimeout: PRODUCER_REQUEST_TIMEOUT_MS,
      retry: {
        retries: PRODUCER_TRIES - 1,
        initialRetryTime: PRODUCER_RETRY_WAIT_MS,
        maxRetryTime: PRODUCER_RETRY_WAIT_MS,
      },
    });
    this.redelivery = options.redelivery ?? DEFAULT_REDELIVERY;
    this.handlerTimeoutMs = options.handlerTimeoutMs;
    this.concurrency = options.concurrency ?? DEFAULT_CONSUMER_CONCURRENCY;
  }

  async publish(
    tenantId: TenantId | null,
    topic: string,
    payload: Buffer | object,
    opts?: PublishOptions,
  ): Promise<void> {
    const kafkaTopic = toKafkaTopic(topic);
    await publishEnveloped(
      'kafka',
      tenantId,
      topic,
      payload,
      opts,
      async (message) => {
        try {
          await this.ensureTopics([kafkaTopic]);
          await this.send(kafkaTopic, {
            key: opts?.key ? Buffer.from(opts.key) : null,
            value: message.data,
            headers: message.properties,
          });
        } catch (err) {
          throw kafkaFailure(err);
        }
      },
    );
  }

  async subscribe(
    topic: string,
    subscription: string,
    handler: MessageHandler,
    opts?: SubscribeOptions,
  ): Promise<MessageSubscription> {
    const kafkaTopic = toKafkaTopic(topic);
    const dlqTopic = toKafkaTopic(deadLetterTopic(topic));
    await this.ensureTopics([kafkaTopic, dlqTopic]);
    const retained = opts?.start === 'retained';
    if (!retained) await this.pinNewGroupToEnd(subscription, kafkaTopic);

    await this.pinNewGroupToEnd(deadLetterGroup(subscription), dlqTopic);

    // A client of its own. kafkajs keeps the committed offsets of a group once
    // per client, and a member that joins empties them: a second member of the
    // same group in this process made the first one crash ("Cannot read
    // properties of undefined") and its messages come twice. The client holds
    // no connection; each consumer opens its own either way.
    const consumer = this.newClient().consumer({ groupId: subscription });
    const labels = consumerLabels(
      'kafka',
      destinationName(topic),
      subscription,
    );
    const closing = new AbortController();
    let reportStopped: (err: unknown) => void = () => undefined;
    const stopped = new Promise<unknown>((resolve) => {
      reportStopped = resolve;
    });

    consumer.on(consumer.events.CRASH, ({ payload }) => {
      if (payload.restart || closing.signal.aborted) return;
      this.logger.error(
        'consumer-crashed',
        'Kafka consumer crashed and will not restart; the subscription stops and is resubscribed',
        payload.error,
        {
          'messaging.system': 'kafka',
          'messaging.destination.name': kafkaTopic,
          'messaging.consumer.group.name': subscription,
        },
      );
      reportStopped(payload.error);
    });

    await consumer.connect();
    try {
      await consumer.subscribe({
        topics: [kafkaTopic],
        fromBeginning: retained,
      });
      const metrics = consumerMetrics();
      const progress = new SubscriptionProgress();
      await consumer.run({
        partitionsConsumedConcurrently: opts?.concurrency ?? this.concurrency,
        eachMessage: async (payload) => {
          const { partition, message } = payload;
          const published = Number(message.timestamp);
          if (published > 0) {
            metrics.lag.observe(
              labels,
              Math.max(0, (Date.now() - published) / 1000),
            );
          }
          metrics.inFlight.inc(labels);
          try {
            const outcome = await deliver({
              progress,
              attempt: (signal) =>
                consumeEnveloped(
                  'kafka',
                  kafkaTopic,
                  subscription,
                  message.value ?? Buffer.alloc(0),
                  headersToStrings(message.headers),
                  handler,
                  signal,
                ),
              redelivery: this.redelivery,
              handlerTimeoutMs: this.handlerTimeoutMs,
              closed: closing.signal,
              heartbeat: () => payload.heartbeat(),
              heartbeatEveryMs: RETRY_HEARTBEAT_MS,
              labels,
              fields: {
                'messaging.system': 'kafka',
                'messaging.destination.name': kafkaTopic,
                'messaging.consumer.group.name': subscription,
                'messaging.kafka.offset': message.offset,
              },
            });
            // Throwing out of eachMessage (not returning) keeps the offset
            // uncommitted, so the message is redelivered, not lost.
            if (outcome.kind === 'closed') throw new SubscriptionClosedError();
            if (outcome.kind === 'dead-letter') {
              await this.deadLetter(
                dlqTopic,
                kafkaTopic,
                subscription,
                partition,
                message,
                outcome,
              );
              metrics.deadLettered.inc(labels);
            }
          } finally {
            metrics.inFlight.dec(labels);
          }
        },
      });
    } catch (err) {
      await consumer.disconnect().catch(() => undefined);
      throw err;
    }

    const handle: MessageSubscription = {
      stopped,
      close: async () => {
        if (closing.signal.aborted) return;
        // A message waiting to be retried stops waiting; its offset stays
        // uncommitted, so it is redelivered, not lost.
        closing.abort();
        this.subscriptions.delete(handle);
        await consumer.disconnect().catch(() => undefined);
      },
    };
    this.subscriptions.add(handle);
    return handle;
  }

  async close(): Promise<void> {
    await Promise.all([...this.subscriptions].map((s) => s.close()));
    const producer = this.producer;
    const admin = this.admin;
    this.producer = null;
    this.admin = null;
    await Promise.all([
      producer?.then((p) => p.disconnect()).catch(() => undefined),
      admin?.then((a) => a.disconnect()).catch(() => undefined),
    ]);
  }

  async onModuleDestroy() {
    await this.close();
  }

  /**
   * Not offered on Kafka: its dead-letter topic is one log shared by every
   * consumer group, so "this subscription's, minus those redriven" is a
   * group's offset, which only moves past a message in order. The broker's
   * own tools read and replay it.
   */
  deadMessages(): Promise<DeadMessages> {
    return Promise.reject(this.noDeadLetterActions());
  }

  redriveDeadMessages(): Promise<number> {
    return Promise.reject(this.noDeadLetterActions());
  }

  private noDeadLetterActions(): AppError {
    return new AppError('FAILED_PRECONDITION', {
      detail:
        'Dead messages cannot be listed or redriven with MESSAGING_ADAPTER=kafka; use the Kafka tools on <topic>-DLQ',
    });
  }

  health(): Promise<CapabilityHealth> {
    return probeCapability('kafka', async () => {
      const admin = await this.getAdmin();
      await admin.describeCluster();
    });
  }

  private async deadLetter(
    dlqTopic: string,
    sourceTopic: string,
    subscription: string,
    partition: number,
    message: KafkaMessage,
    outcome: {
      reason: 'poison' | 'exhausted';
      error: unknown;
      attempts: number;
    },
  ): Promise<void> {
    const err = outcome.error;
    this.logger.error(
      'message-dead-lettered',
      outcome.reason === 'poison'
        ? 'Message can never be handled (poison); routing it to the dead-letter topic'
        : 'Message handler failed after all redeliveries; routing it to the dead-letter topic',
      err,
      {
        'messaging.system': 'kafka',
        'messaging.destination.name': sourceTopic,
        'messaging.consumer.group.name': subscription,
        'messaging.dlq.name': dlqTopic,
        'messaging.dlq.reason': outcome.reason,
        'messaging.retry.max': this.redelivery.maxRedeliveries,
      },
    );
    const headers: IHeaders = {
      ...(message.headers ?? {}),
      'x-dlq-original-topic': sourceTopic,
      'x-dlq-original-partition': String(partition),
      'x-dlq-original-offset': message.offset,
      [DEAD_LETTER_OWNER]: subscription,
      'x-dlq-reason': outcome.reason,
      [DEAD_LETTER_ATTEMPTS]: String(outcome.attempts),
      'x-dlq-error': err instanceof Error ? err.message : String(err),
    };
    await this.send(dlqTopic, {
      key: message.key,
      value: message.value,
      headers,
    });
  }

  private async send(
    topic: string,
    message: { key?: Buffer | null; value: Buffer | null; headers?: IHeaders },
  ): Promise<void> {
    const producer = await this.getProducer();
    await producer.send({
      topic,
      messages: [message],
      timeout: PRODUCER_ACK_TIMEOUT_MS,
    });
  }

  /**
   * A group with no committed offsets gets them set to the current end of
   * each partition, so it consumes exactly what is published from now on.
   * Skipped when offsets exist (the group resumes where it stopped) or when
   * the group is already running elsewhere.
   */
  private async pinNewGroupToEnd(
    groupId: string,
    topic: string,
  ): Promise<void> {
    const admin = await this.getAdmin();
    const [committed] = await retryRetriable(() =>
      admin.fetchOffsets({ groupId, topics: [topic] }),
    );
    const hasOffsets = committed?.partitions.some((p) => p.offset !== '-1');
    if (hasOffsets) return;
    const ends = await retryRetriable(() => admin.fetchTopicOffsets(topic));
    try {
      await admin.setOffsets({
        groupId,
        topic,
        partitions: ends.map((p) => ({
          partition: p.partition,
          offset: p.high,
        })),
      });
    } catch (err) {
      this.logger.warn(
        'group-pin-failed',
        'Could not pin a new consumer group to the topic end',
        {
          'messaging.system': 'kafka',
          'messaging.consumer.group.name': groupId,
          'messaging.destination.name': topic,
        },
        err,
      );
    }
  }

  private ensureTopics(topics: string[]): Promise<void> {
    return Promise.all(
      topics.map((topic) => {
        const known = this.knownTopics.get(topic);
        if (known) return known;
        const created = this.getAdmin()
          .then(async (admin) => {
            // Not `waitForLeaders`: it gives up when the broker does not know
            // the new topic yet, which happens for a moment under load, and
            // does not wait at all for one another process just created.
            await admin.createTopics({
              topics: [{ topic }],
              waitForLeaders: false,
            });
            await retryRetriable(() =>
              admin.fetchTopicMetadata({ topics: [topic] }),
            );
          })
          .catch((err) => {
            this.knownTopics.delete(topic);
            throw err;
          });
        this.knownTopics.set(topic, created);
        return created;
      }),
    ).then(() => undefined);
  }

  private getProducer(): Promise<Producer> {
    if (!this.producer) {
      const producer = this.kafka.producer({ allowAutoTopicCreation: false });
      this.producer = producer
        .connect()
        .then(() => producer)
        .catch((err) => {
          this.producer = null;
          throw err;
        });
    }
    return this.producer;
  }

  private getAdmin(): Promise<Admin> {
    if (!this.admin) {
      const admin = this.kafka.admin();
      this.admin = admin
        .connect()
        .then(() => admin)
        .catch((err) => {
          this.admin = null;
          throw err;
        });
    }
    return this.admin;
  }
}
