import type { TenantId } from '../../../kernel/keyspace';
import { capabilityUp, type CapabilityHealth } from '../../capability';
import {
  DEAD_LETTER_ATTEMPTS,
  DEAD_LETTER_OWNER,
  DEAD_LETTER_SUBSCRIPTION,
  deadLetterTopic,
  isDeadLetterOf,
  DEFAULT_REDELIVERY,
  redriveProperties,
  type DeadMessages,
  type MessagingAdapter,
  type MessageHandler,
  type MessageSubscription,
  type PublishOptions,
  type RedeliveryOptions,
  type RedriveSelection,
  type SubscribeOptions,
} from '../messaging.port';
import {
  consumeEnveloped,
  tenantOf,
  describeDeadLetter,
  publishEnveloped,
} from '../messaging.envelope';
import { deliver } from '../messaging.delivery';
import {
  DEFAULT_CONSUMER_CONCURRENCY,
  CONSUMER_WINDOW_FACTOR,
  KeyedLimiter,
} from '../messaging.concurrency';
import { consumerLabels } from '../messaging.metrics';

interface Member {
  handler: MessageHandler;
  open: boolean;
  keyShared: boolean;
  /** Ordering of the member's messages: none, per key, or the whole stream. */
  ordering: 'none' | 'key' | 'stream';
  /** Settles its messages with the adapters' bounded, key-ordered concurrency. */
  limiter: KeyedLimiter;
  closing: AbortController;
}

interface Subscription {
  members: Member[];
  /** Messages that arrived while no member was open, kept like a broker does. */
  backlog: Delivery[];
}

interface Delivery {
  data: Buffer;
  properties: Record<string, string>;
  key?: string;
  /** Set on a dead letter. */
  id?: string;
  at?: Date;
}

function hashKey(key: string): number {
  let h = 0;
  for (let i = 0; i < key.length; i += 1) h = (h * 31 + key.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/**
 * In-process broker with the port's delivery contract, for unit tests. It
 * goes through the same envelope and trace propagation as the real adapters,
 * so messages carry their properties from publish to consume.
 */
export class InMemoryBroker implements MessagingAdapter {
  /** topic → subscription → competing members and retained backlog */
  private readonly topics = new Map<string, Map<string, Subscription>>();
  private readonly cursor = new Map<string, number>();
  private readonly members = new Set<Member>();
  private sequence = 0;

  constructor(
    private readonly redelivery: RedeliveryOptions = DEFAULT_REDELIVERY,
    private readonly handlerTimeoutMs?: number,
  ) {}

  /** Every message published, as it went on the wire. */
  readonly sent: Array<Delivery & { topic: string }> = [];

  publish(
    tenantId: TenantId | null,
    topic: string,
    payload: Buffer | object,
    opts?: PublishOptions,
  ): Promise<void> {
    return publishEnveloped(
      'memory',
      tenantId,
      topic,
      payload,
      opts,
      (message) => {
        this.route(topic, {
          data: message.data,
          properties: message.properties,
          key: opts?.key,
        });
        return Promise.resolve();
      },
    );
  }

  private route(topic: string, delivery: Delivery): void {
    this.sent.push({ topic, ...delivery });
    for (const [name, sub] of this.topics.get(topic) ?? []) {
      this.deliver(topic, name, sub, delivery);
    }
  }

  private subscriptionOf(topic: string, name: string): Subscription {
    const subs = this.topics.get(topic) ?? new Map<string, Subscription>();
    this.topics.set(topic, subs);
    let sub = subs.get(name);
    if (!sub) {
      sub = { members: [], backlog: [] };
      subs.set(name, sub);
    }
    return sub;
  }

  subscribe(
    topic: string,
    subscription: string,
    handler: MessageHandler,
    opts?: SubscribeOptions,
  ): Promise<MessageSubscription> {
    const isNew = !this.topics.get(topic)?.has(subscription);
    const sub = this.subscriptionOf(topic, subscription);
    if (isNew && opts?.start === 'retained') {
      sub.backlog.push(...this.sent.filter((m) => m.topic === topic));
    }
    this.subscriptionOf(deadLetterTopic(topic), DEAD_LETTER_SUBSCRIPTION);
    const members = sub.members;
    const concurrency = opts?.concurrency ?? DEFAULT_CONSUMER_CONCURRENCY;
    const member: Member = {
      handler,
      open: true,
      keyShared: opts?.type === 'key_shared',
      ordering:
        (opts?.type ?? 'shared') === 'shared'
          ? 'none'
          : opts?.type === 'key_shared'
            ? 'key'
            : 'stream',
      limiter: new KeyedLimiter(
        concurrency,
        concurrency * CONSUMER_WINDOW_FACTOR,
      ),
      closing: new AbortController(),
    };
    members.push(member);
    this.members.add(member);
    for (const delivery of sub.backlog.splice(0)) {
      this.deliver(topic, subscription, sub, delivery);
    }
    return Promise.resolve({
      close: async () => {
        member.open = false;
        member.closing.abort();
        members.splice(members.indexOf(member), 1);
        this.members.delete(member);
        await member.limiter.drain();
      },
    });
  }

  deadMessages(
    topic: string,
    subscription: string | undefined,
    limit: number,
  ): Promise<DeadMessages> {
    const all = this.deadLetters(topic).filter((m) =>
      isDeadLetterOf(subscription, m.properties),
    );
    return Promise.resolve({
      messages: all.slice(0, limit).map(({ id, at, data, properties }) =>
        describeDeadLetter(topic, {
          id: id!,
          data,
          properties,
          failedAt: at!,
        }),
      ),
      more: all.length > limit,
    });
  }

  redriveDeadMessages(
    topic: string,
    { subscription, id }: RedriveSelection,
    count: number,
  ): Promise<number> {
    const dead = this.deadLetters(topic);
    const redriven = dead
      .filter(
        (m) =>
          isDeadLetterOf(subscription, m.properties) && (!id || m.id === id),
      )
      .slice(0, id ? 1 : count);
    for (const m of redriven) dead.splice(dead.indexOf(m), 1);
    for (const { data, properties, key } of redriven) {
      this.route(topic, {
        data,
        key,
        properties: redriveProperties(properties),
      });
    }
    return Promise.resolve(redriven.length);
  }

  private deadLetters(topic: string): Delivery[] {
    return this.subscriptionOf(deadLetterTopic(topic), DEAD_LETTER_SUBSCRIPTION)
      .backlog;
  }

  async close(): Promise<void> {
    const members = [...this.members];
    this.members.clear();
    for (const member of members) member.closing.abort();
    this.topics.clear();
    await Promise.all(members.map((m) => m.limiter.drain()));
  }

  health(): Promise<CapabilityHealth> {
    return Promise.resolve(capabilityUp('memory'));
  }

  private deliver(
    topic: string,
    subscription: string,
    sub: Subscription,
    delivery: Delivery,
  ): void {
    const open = sub.members.filter((m) => m.open);
    if (open.length === 0) {
      sub.backlog.push(delivery);
      return;
    }
    let member: Member;
    if (delivery.key !== undefined && open[0].keyShared) {
      member = open[hashKey(delivery.key) % open.length];
    } else {
      const key = `${topic}\0${subscription}`;
      const next = (this.cursor.get(key) ?? 0) % open.length;
      this.cursor.set(key, next + 1);
      member = open[next];
    }
    const orderingKey =
      member.ordering === 'none'
        ? String((this.sequence += 1))
        : member.ordering === 'key'
          ? (delivery.key ?? '')
          : '';
    void member.limiter.run(
      orderingKey,
      async () => {
        const outcome = await deliver({
          attempt: (signal) =>
            consumeEnveloped(
              'memory',
              topic,
              subscription,
              delivery.data,
              delivery.properties,
              member.handler,
              signal,
            ),
          redelivery: this.redelivery,
          handlerTimeoutMs: this.handlerTimeoutMs,
          closed: member.closing.signal,
          labels: consumerLabels('memory', topic, subscription),
          fields: { 'messaging.destination.name': topic },
        });
        if (outcome.kind === 'dead-letter') {
          const { error, reason, attempts } = outcome;
          this.route(deadLetterTopic(topic), {
            ...delivery,
            id: `dead-letter-${(this.sequence += 1)}`,
            at: new Date(),
            properties: {
              ...delivery.properties,
              [DEAD_LETTER_OWNER]: subscription,
              'x-dlq-reason': reason,
              [DEAD_LETTER_ATTEMPTS]: String(attempts),
              'x-dlq-error': error instanceof Error ? error.message : 'unknown',
            },
          });
        } else if (outcome.kind === 'closed') {
          // Left unsettled: like a broker, hand it to whoever is still open.
          this.deliver(topic, subscription, sub, delivery);
        }
      },
      tenantOf(delivery.properties),
    );
  }
}
