import { toTenantId } from '../../../kernel/keyspace';
import { CONSUMER_WINDOW_FACTOR } from '../messaging.concurrency';
import type Pulsar from 'pulsar-client';
import { AppError } from '../../../kernel/errors/app-error';
import {
  CapabilityUnavailableError,
  PermanentFailureError,
} from '../../capability';
import { PulsarMessagingAdapter } from '../adapters/pulsar/pulsar-messaging.adapter';
import { encodeOutgoing } from '../messaging.envelope';
import {
  MESSAGING_HANDLER_TIMEOUT_MS,
  MESSAGING_PUBLISH_TIMEOUT_MS,
  PoisonMessageError,
} from '../messaging.port';

interface FakeMessage {
  getData(): Buffer;
  getProperties(): Record<string, string>;
  getRedeliveryCount(): number;
  getMessageId(): { toString(): string };
  getPartitionKey(): string;
  getPublishTimestamp(): number;
}

let nextId = 0;

function message(n = 1, key = ''): FakeMessage {
  const out = encodeOutgoing(toTenantId('acme'), 't', { n }, { event: {} });
  const id = `1:${(nextId += 1)}:-1`;
  return {
    getData: () => out.data,
    getProperties: () => out.properties,
    getRedeliveryCount: () => 0,
    getMessageId: () => ({ toString: () => id }),
    getPartitionKey: () => key,
    getPublishTimestamp: () => Date.now(),
  };
}

/** A consumer whose receive() hands out queued messages, then blocks. */
function fakeConsumer() {
  const queue: Array<FakeMessage | Error> = [];
  let waiting: ((m: FakeMessage | Error) => void) | null = null;
  let closed = false;
  const consumer = {
    receive: jest.fn(
      () =>
        new Promise<FakeMessage>((resolve, reject) => {
          const take = (m: FakeMessage | Error) =>
            m instanceof Error ? reject(m) : resolve(m);
          const next = queue.shift();
          if (next) take(next);
          else waiting = take;
        }),
    ),
    acknowledge: jest.fn(() => Promise.resolve(null)),
    negativeAcknowledge: jest.fn(),
    close: jest.fn(() => {
      closed = true;
      waiting?.(new Error('AlreadyClosed'));
      waiting = null;
      return Promise.resolve(null);
    }),
  };
  const push = (m: FakeMessage | Error) => {
    if (closed) return;
    if (waiting) {
      const w = waiting;
      waiting = null;
      w(m);
    } else queue.push(m);
  };
  return { consumer, push };
}

const redelivery = {
  maxRedeliveries: 2,
  redeliveryDelayMs: 1_000,
  maxRedeliveryDelayMs: 4_000,
};

function adapterWith(
  consumer: unknown,
  send = jest.fn(() => Promise.resolve()),
) {
  const dlqSubscription = { close: jest.fn(() => Promise.resolve(null)) };
  const subscribe = jest
    .fn()
    .mockResolvedValueOnce(dlqSubscription)
    .mockResolvedValue(consumer);
  const producer = { send, close: jest.fn(() => Promise.resolve(null)) };
  const createProducer = jest.fn(() => Promise.resolve(producer));
  const client = { subscribe, createProducer } as unknown as Pulsar.Client;
  const adapter = new PulsarMessagingAdapter(client, {
    namespace: 'tropis/test',
    redelivery,
  });
  return { adapter, subscribe, createProducer, send, dlqSubscription };
}

const flush = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

describe('PulsarMessagingAdapter', () => {
  afterEach(() => jest.useRealTimers());

  it('rejects a namespace that is not <tenant>/<namespace>', () => {
    expect(
      () =>
        new PulsarMessagingAdapter({} as Pulsar.Client, {
          namespace: 'persistent://public/default',
        }),
    ).toThrow(/PULSAR_NAMESPACE/);
  });

  it("creates the dead-letter subscription first, in the environment's namespace, with no ack timeout", async () => {
    // Arrange
    const { consumer } = fakeConsumer();
    const { adapter, subscribe, dlqSubscription } = adapterWith(consumer);

    // Act
    const sub = await adapter.subscribe('user-events', 'user-sub', () => {});

    // Assert
    expect(subscribe).toHaveBeenNthCalledWith(1, {
      topic: 'persistent://tropis/test/user-events-DLQ',
      subscription: 'dead-letters',
      subscriptionType: 'Shared',
    });
    expect(dlqSubscription.close).toHaveBeenCalled();
    const options = (subscribe.mock.calls as unknown[][])[1][0] as Record<
      string,
      unknown
    >;
    expect(options).toMatchObject({
      topic: 'persistent://tropis/test/user-events',
      deadLetterPolicy: {
        maxRedeliverCount: 2,
        deadLetterTopic: 'persistent://tropis/test/user-events-DLQ',
        initialSubscriptionName: 'dead-letters',
      },
    });
    expect(options).not.toHaveProperty('ackTimeoutMs');
    await sub.close();
  });

  it('retries a failed message in place: its key waits behind it, other keys go on', async () => {
    // Arrange
    jest.useFakeTimers();
    const { consumer, push } = fakeConsumer();
    const { adapter } = adapterWith(consumer);
    const seen: string[] = [];
    let failOnce = true;
    const sub = await adapter.subscribe(
      't',
      's',
      (data) => {
        const { n } = JSON.parse(data.toString()) as { n: number };
        if (n === 1 && failOnce) {
          failOnce = false;
          throw new Error('transient');
        }
        seen.push(String(n));
      },
      { type: 'key_shared' },
    );

    // Act
    push(message(1, 'a'));
    push(message(2, 'a'));
    push(message(3, 'b'));
    await jest.advanceTimersByTimeAsync(0);

    // Assert: b went ahead; a's second message waits behind its first
    expect(seen).toEqual(['3']);
    await jest.advanceTimersByTimeAsync(redelivery.redeliveryDelayMs);
    expect(seen).toEqual(['3', '1', '2']);
    expect(consumer.acknowledge).toHaveBeenCalledTimes(3);
    expect(consumer.negativeAcknowledge).not.toHaveBeenCalled();
    await sub.close();
  });

  it('settles shared messages in parallel up to the concurrency limit, and stops receiving at the window', async () => {
    // Arrange: handlers that stay open until released
    const { consumer, push } = fakeConsumer();
    const { adapter } = adapterWith(consumer);
    const release: Array<() => void> = [];
    let running = 0;
    let peak = 0;
    const sub = await adapter.subscribe(
      't',
      's',
      () =>
        new Promise<void>((resolve) => {
          running += 1;
          peak = Math.max(peak, running);
          release.push(() => {
            running -= 1;
            resolve();
          });
        }),
      { type: 'shared', concurrency: 2 },
    );

    const window = 2 * CONSUMER_WINDOW_FACTOR;

    // Act
    const total = window + 2;
    for (let i = 1; i <= total; i += 1) push(message(i, `k${i}`));
    for (let i = 0; i < window; i += 1) await flush();

    // Assert
    expect(running).toBe(2);
    expect(consumer.receive).toHaveBeenCalledTimes(window);
    release.shift()!();
    await flush();
    await flush();
    expect(consumer.receive).toHaveBeenCalledTimes(window + 1);
    while (release.length) {
      release.shift()!();
      await flush();
      await flush();
    }
    expect(peak).toBe(2);
    expect(consumer.acknowledge).toHaveBeenCalledTimes(total);
    await sub.close();
  });

  it('keeps an exclusive subscription in order', async () => {
    // Arrange
    const { consumer, push } = fakeConsumer();
    const { adapter } = adapterWith(consumer);
    let running = 0;
    let peak = 0;
    const sub = await adapter.subscribe(
      't',
      's',
      async () => {
        running += 1;
        peak = Math.max(peak, running);
        await flush();
        running -= 1;
      },
      { type: 'exclusive' },
    );

    // Act
    for (let i = 1; i <= 3; i += 1) push(message(i, `k${i}`));
    for (let i = 0; i < 10; i += 1) await flush();

    // Assert
    expect(consumer.acknowledge).toHaveBeenCalledTimes(3);
    expect(peak).toBe(1);
    await sub.close();
  });

  it.each([
    ['poison', new PoisonMessageError('not an object'), 1],
    ['poison', AppError.validation([]), 1],
    ['exhausted', new Error('bug'), redelivery.maxRedeliveries + 1],
  ])(
    'dead-letters a %s message, saying why, then acks it',
    async (reason, failure, tries) => {
      // Arrange
      jest.useFakeTimers();
      const { consumer, push } = fakeConsumer();
      const { adapter, send } = adapterWith(consumer);
      let attempts = 0;
      const sub = await adapter.subscribe('t', 's', () => {
        attempts += 1;
        throw failure;
      });

      // Act
      push(message(1, 'k'));
      await jest.advanceTimersByTimeAsync(10_000);

      // Assert
      expect(attempts).toBe(tries);
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({
          partitionKey: 'k',
          properties: expect.objectContaining({
            'x-dlq-subscription': 's',
            'x-dlq-reason': reason,
            'x-dlq-error': failure.message,
            'x-dlq-original-topic': 'persistent://tropis/test/t',
          }) as unknown,
        }),
      );
      expect(consumer.acknowledge).toHaveBeenCalledTimes(1);
      await sub.close();
    },
  );

  describe('redriving', () => {
    const dead = (n: number, properties: Record<string, string> = {}) => {
      const msg = message(n, 'k');
      return {
        ...msg,
        getProperties: () => ({
          ...msg.getProperties(),
          'x-dlq-subscription': 's',
          'x-dlq-reason': 'exhausted',
          ...properties,
        }),
      };
    };
    /** The adapter with these dead letters, and what happened to them in order. */
    function withDeadLetters(messages: FakeMessage[]) {
      const steps: string[] = [];
      const { consumer, push } = fakeConsumer();
      consumer.acknowledge.mockImplementation(() => {
        steps.push('ack');
        return Promise.resolve(null);
      });
      const send = jest.fn((_message: Pulsar.ProducerMessage) => {
        steps.push('publish');
        return Promise.resolve();
      });
      const { adapter, subscribe } = adapterWith(consumer, send as never);
      subscribe.mockReset().mockResolvedValue(consumer);
      messages.forEach(push);
      push(new Error('TimeOut'));
      return { adapter, consumer, send, steps, subscribe };
    }

    it('lets go of a dead letter only once the broker has the message again', async () => {
      const { adapter, consumer, send, steps } = withDeadLetters([dead(1)]);

      await expect(adapter.redriveDeadMessages('t', {}, 5)).resolves.toBe(1);

      expect(steps).toEqual(['publish', 'ack']);
      const { properties } = send.mock.calls[0][0];
      expect(properties).toMatchObject({ 'x-redrive-subscription': 's' });
      expect(Object.keys(properties!)).not.toContain('x-dlq-reason');
      expect(consumer.close).toHaveBeenCalled();
    });

    it('keeps it when the publish fails, and says so', async () => {
      const { adapter, consumer, send } = withDeadLetters([dead(1)]);
      send.mockRejectedValue(new Error('NotConnected'));

      await expect(
        adapter.redriveDeadMessages('t', {}, 1),
      ).rejects.toBeInstanceOf(CapabilityUnavailableError);

      expect(consumer.acknowledge).not.toHaveBeenCalled();
      expect(consumer.close).toHaveBeenCalled();
    });

    // Pulsar's own policy moved it and names nobody: every consumer gets it.
    it('names no target for a message nobody is known to have given up', async () => {
      const { adapter, send } = withDeadLetters([
        dead(1, { 'x-dlq-subscription': '', REAL_TOPIC: 't' }),
      ]);

      await adapter.redriveDeadMessages('t', {}, 1);

      const names = Object.keys(send.mock.calls[0][0].properties!);
      expect(names).not.toContain('x-redrive-subscription');
      expect(names).not.toContain('REAL_TOPIC');
    });

    it('waits for its turn while somebody else reads, and acks nothing by looking', async () => {
      const { adapter, consumer, subscribe } = withDeadLetters([dead(1)]);
      subscribe.mockRejectedValueOnce(new Error('ConsumerBusy'));

      const { messages } = await adapter.deadMessages('t', 's', 5);

      expect(messages).toHaveLength(1);
      expect(subscribe).toHaveBeenLastCalledWith(
        expect.objectContaining({ subscriptionType: 'Exclusive' }),
      );
      expect(consumer.acknowledge).not.toHaveBeenCalled();
      expect(consumer.close).toHaveBeenCalled();
    });
  });

  it('subscribes while an operator reads the dead letters', async () => {
    const { consumer } = fakeConsumer();
    const { adapter, subscribe } = adapterWith(consumer);
    subscribe
      .mockReset()
      .mockRejectedValueOnce(new Error('ConsumerBusy'))
      .mockResolvedValue(consumer);

    const sub = await adapter.subscribe('t', 's', () => {});

    expect(subscribe).toHaveBeenCalledTimes(2);
    await sub.close();
  });

  it('abandons an attempt at the handler timeout, aborts its signal and retries', async () => {
    // Arrange
    jest.useFakeTimers();
    const { consumer, push } = fakeConsumer();
    const { adapter } = adapterWith(consumer);
    const signals: AbortSignal[] = [];
    const sub = await adapter.subscribe('t', 's', (_d, _e, signal) => {
      signals.push(signal);
      // The first attempt hangs; the retry succeeds.
      return signals.length === 1 ? new Promise<void>(() => {}) : undefined;
    });

    // Act
    push(message());
    await jest.advanceTimersByTimeAsync(MESSAGING_HANDLER_TIMEOUT_MS - 1);
    expect(signals[0].aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1 + redelivery.redeliveryDelayMs);

    // Assert
    expect(signals[0].aborted).toBe(true);
    expect(signals).toHaveLength(2);
    expect(consumer.acknowledge).toHaveBeenCalledTimes(1);
    await sub.close();
  });

  it('leaves a message waiting for its retry unacked when the subscription closes', async () => {
    jest.useFakeTimers();
    const { consumer, push } = fakeConsumer();
    const { adapter } = adapterWith(consumer);
    let attempts = 0;
    const sub = await adapter.subscribe('t', 's', () => {
      attempts += 1;
      throw new Error('transient');
    });
    push(message());
    await jest.advanceTimersByTimeAsync(0);
    await sub.close();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(attempts).toBe(1);
    expect(consumer.acknowledge).not.toHaveBeenCalled();
    expect(consumer.close).toHaveBeenCalled();
  });

  it('stops and settles `stopped` when receive fails', async () => {
    const { consumer, push } = fakeConsumer();
    const { adapter } = adapterWith(consumer);
    const sub = await adapter.subscribe('t', 's', () => {});
    const failure = new Error('connection reset');
    push(failure);
    await expect(sub.stopped).resolves.toBe(failure);
    expect(consumer.close).toHaveBeenCalled();
  });

  it('lets the handler in flight finish and ack before closing the consumer', async () => {
    const { consumer, push } = fakeConsumer();
    const { adapter } = adapterWith(consumer);
    let finish: () => void = () => undefined;
    const sub = await adapter.subscribe(
      't',
      's',
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    push(message());
    await flush();

    const closing = sub.close();
    await flush();
    expect(consumer.close).not.toHaveBeenCalled();

    finish();
    await closing;
    expect(consumer.acknowledge).toHaveBeenCalledTimes(1);
    expect(consumer.close).toHaveBeenCalled();
    expect(consumer.acknowledge.mock.invocationCallOrder[0]).toBeLessThan(
      consumer.close.mock.invocationCallOrder[0],
    );
  });
});

describe('PulsarMessagingAdapter.publish', () => {
  it('gives the producer a send timeout and the namespaced topic', async () => {
    const { adapter, createProducer } = adapterWith(fakeConsumer().consumer);
    await adapter.publish(null, 'user-events', { n: 1 });
    expect(createProducer).toHaveBeenCalledWith(
      expect.objectContaining({
        topic: 'persistent://tropis/test/user-events',
        sendTimeoutMs: MESSAGING_PUBLISH_TIMEOUT_MS,
      }),
    );
  });

  it('classifies a send error: broker unreachable, message rejected, or as it is', async () => {
    const failing = (message: string) => {
      const cause = new Error(`Failed to send message: ${message}`);
      const send = jest.fn(() => Promise.reject(cause));
      const { adapter } = adapterWith(fakeConsumer().consumer, send);
      return {
        cause,
        err: adapter.publish(null, 't', { n: 1 }).catch((e: unknown) => e),
      };
    };
    expect(await failing('TimeOut').err).toBeInstanceOf(
      CapabilityUnavailableError,
    );
    const rejected = failing('MessageTooBig');
    const err = await rejected.err;
    expect(err).toBeInstanceOf(PermanentFailureError);
    expect((err as Error).cause).toBe(rejected.cause);
    const unknown = failing('UnknownError');
    expect(await unknown.err).toBe(unknown.cause);
  });

  it.each([
    ['replaces a producer that can never send again', 'AlreadyClosed', 2],
    ['keeps a producer after an outage, which it reconnects', 'TimeOut', 1],
  ])('%s', async (_rule, error, producers) => {
    const send = jest
      .fn<Promise<void>, []>()
      .mockRejectedValueOnce(new Error(`Failed to send message: ${error}`))
      .mockResolvedValue(undefined);
    const { adapter, createProducer } = adapterWith(
      fakeConsumer().consumer,
      send,
    );
    await expect(adapter.publish(null, 't', { n: 1 })).rejects.toThrow();
    await adapter.publish(null, 't', { n: 2 });
    expect(createProducer).toHaveBeenCalledTimes(producers);
  });
});
