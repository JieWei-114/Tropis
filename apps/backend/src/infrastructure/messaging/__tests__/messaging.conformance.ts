import { toTenantId } from '../../../kernel/keyspace';
import {
  sleep,
  uniqueId,
} from '../../capability/__tests__/conformance-helpers';
import { CapabilityUnavailableError } from '../../capability';
import {
  DEAD_LETTER_SUBSCRIPTION,
  deadLetterTopic,
  PoisonMessageError,
  redeliveryDelay,
  type MessagingAdapter,
  type MessageSubscription,
  type RedeliveryOptions,
} from '../messaging.port';

export interface MessagingConformanceTarget {
  /** Redelivery policy the adapter under test was built with. */
  redelivery: RedeliveryOptions;
  make(): Promise<MessagingAdapter> | MessagingAdapter;
  teardown?(broker: MessagingAdapter): Promise<void> | void;
  /** How long to wait for an expected delivery. */
  deliveryTimeoutMs?: number;
  /** False for an adapter that cannot list and redrive dead messages. */
  deadLetterActions?: boolean;
  /** What reads a subscription's dead letters; DEAD_LETTER_SUBSCRIPTION by default. */
  deadLetterReader?: (subscription: string) => string;
  /** Asks the broker itself whether any subscription of `topic` holds a message. */
  expectNoBacklog?: (topic: string) => Promise<void>;
  /** The handler timeout the adapter under test was built with. */
  handlerTimeoutMs: number;
}

async function waitFor(
  condition: () => boolean,
  timeoutMs: number,
  what: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await sleep(50);
  }
}

/** Behaviour every MessagingPort adapter must share. */
export function describeMessagingPort(
  adapter: string,
  target: MessagingConformanceTarget,
): void {
  describe(`MessagingPort conformance: ${adapter}`, () => {
    let broker: MessagingAdapter;
    const open: MessageSubscription[] = [];
    const timeout = target.deliveryTimeoutMs ?? 5_000;
    const { maxRedeliveries, redeliveryDelayMs } = target.redelivery;
    const budgetMs = Array.from({ length: maxRedeliveries + 1 }, (_, i) =>
      redeliveryDelay(target.redelivery, i),
    ).reduce((a, b) => a + b, 0);
    const newTopic = () =>
      `persistent://public/default/conformance-${uniqueId().slice(0, 12)}`;

    const subscribe = async (
      ...args: Parameters<MessagingAdapter['subscribe']>
    ) => {
      const sub = await broker.subscribe(...args);
      open.push(sub);
      return sub;
    };

    beforeAll(async () => {
      broker = await target.make();
    });

    afterEach(async () => {
      await Promise.all(open.splice(0).map((s) => s.close()));
    });

    afterAll(async () => {
      await broker.close();
      await target.teardown?.(broker);
    });

    it('reports up', async () => {
      expect((await broker.health()).status).toBe('up');
    });

    it('delivers JSON objects and raw buffers to a subscriber', async () => {
      const topic = newTopic();
      const received: Buffer[] = [];
      await subscribe(topic, 'reader', (data) => {
        received.push(data);
      });
      await broker.publish(null, topic, { hello: 'world' });
      await broker.publish(null, topic, Buffer.from([0, 1, 2]), {
        properties: { source: 'conformance' },
      });
      await waitFor(() => received.length === 2, timeout, 'two messages');
      expect(JSON.parse(received[0].toString())).toEqual({ hello: 'world' });
      expect([...received[1]]).toEqual([0, 1, 2]);
    });

    it('does not redeliver an acked message', async () => {
      const topic = newTopic();
      let calls = 0;
      await subscribe(topic, 'reader', () => {
        calls += 1;
      });
      await broker.publish(null, topic, { n: 1 });
      await waitFor(() => calls === 1, timeout, 'first delivery');
      await sleep(redeliveryDelayMs * 2 + 500);
      expect(calls).toBe(1);
    });

    it('redelivers a nacked message after a delay', async () => {
      const topic = newTopic();
      const seen: number[] = [];
      await subscribe(topic, 'reader', () => {
        seen.push(Date.now());
        if (seen.length === 1) throw new Error('transient');
      });
      await broker.publish(null, topic, { n: 1 });
      await waitFor(
        () => seen.length === 2,
        timeout + redeliveryDelayMs * 2,
        'redelivery',
      );
      expect(seen[1] - seen[0]).toBeGreaterThanOrEqual(redeliveryDelayMs * 0.8);
      await sleep(redeliveryDelayMs * 2);
      expect(seen).toHaveLength(2);
    });

    it('dead-letters a message that keeps failing', async () => {
      const topic = newTopic();
      let attempts = 0;
      const dead: Buffer[] = [];
      await subscribe(deadLetterTopic(topic), 'dlq-reader', (data) => {
        dead.push(data);
      });
      await subscribe(topic, 'reader', () => {
        attempts += 1;
        throw new Error('poison');
      });
      await broker.publish(null, topic, { poison: true });
      await waitFor(
        () => dead.length === 1,
        timeout + budgetMs,
        'dead-lettered message',
      );
      expect(JSON.parse(dead[0].toString())).toEqual({ poison: true });
      expect(attempts).toBeGreaterThanOrEqual(maxRedeliveries);
      expect(attempts).toBeLessThanOrEqual(maxRedeliveries + 1);
      await sleep(redeliveryDelayMs * 2);
      expect(dead).toHaveLength(1);
    });

    it('keeps dead-lettered messages for the dead-letter subscription', async () => {
      const topic = newTopic();
      let attempts = 0;
      await subscribe(topic, 'keeper', () => {
        attempts += 1;
        throw new Error('poison');
      });
      await broker.publish(null, topic, { kept: true });
      await waitFor(
        () => attempts >= maxRedeliveries + 1,
        timeout + budgetMs,
        'every attempt',
      );
      await sleep(redeliveryDelayMs + 1_000);
      const dead: Buffer[] = [];
      await subscribe(
        deadLetterTopic(topic),
        target.deadLetterReader?.('keeper') ?? DEAD_LETTER_SUBSCRIPTION,
        (data) => {
          dead.push(data);
        },
      );
      await waitFor(() => dead.length === 1, timeout, 'retained dead letter');
      expect(JSON.parse(dead[0].toString())).toEqual({ kept: true });
    });

    if (target.deadLetterActions === false) {
      it('says that it cannot list or redrive dead messages', async () => {
        await expect(broker.deadMessages('t', 's', 1)).rejects.toMatchObject({
          code: 'FAILED_PRECONDITION',
        });
        await expect(
          broker.redriveDeadMessages('t', {}, 1),
        ).rejects.toMatchObject({ code: 'FAILED_PRECONDITION' });
      });
    } else {
      const deadLetters = async (topic: string, subscription?: string) =>
        (await broker.deadMessages(topic, subscription, 10)).messages;

      it('lists dead messages without taking them, and redrives them oldest first', async () => {
        // Arrange: two messages die, then the cause is fixed.
        const topic = newTopic();
        let fixed = false;
        const handled: string[] = [];
        await subscribe(topic, 'broken', (_data, envelope) => {
          if (!fixed) throw new PoisonMessageError('cannot be handled yet');
          handled.push(envelope.id);
        });
        for (const id of ['dead-1', 'dead-2']) {
          await broker.publish(
            toTenantId('acme'),
            topic,
            { id },
            { event: { id, type: 'conformance.dead' } },
          );
        }
        let listed = await deadLetters(topic, 'broken');
        const deadline = Date.now() + timeout;
        while (listed.length < 2 && Date.now() < deadline) {
          listed = await deadLetters(topic, 'broken');
        }

        // Act
        const again = await deadLetters(topic, 'broken');
        fixed = true;
        const sent = await broker.redriveDeadMessages(
          topic,
          { subscription: 'broken' },
          1,
        );
        await waitFor(() => handled.length === 1, timeout, 'the redriven one');

        // Assert
        expect(listed[0]).toEqual({
          id: expect.any(String) as string,
          topic,
          subscription: 'broken',
          attempts: 1,
          failedAt: expect.any(Date) as Date,
          eventId: 'dead-1',
          eventType: 'conformance.dead',
          tenantId: 'acme',
          reason: 'poison',
          error: 'cannot be handled yet',
        });
        expect(again.map((m) => m.eventId).sort()).toEqual([
          'dead-1',
          'dead-2',
        ]);
        expect(sent).toBe(1);
        const left = await deadLetters(topic, 'broken');
        expect([...handled, ...left.map((m) => m.eventId)].sort()).toEqual([
          'dead-1',
          'dead-2',
        ]);
      });

      // Reproduces the bug: messages that died together were stored as one
      // batch, which the broker drops only once all of it is acknowledged, so
      // a redriven message stayed listed and the next redrive sent it again.
      it('drops a redriven message from the dead letters, also one of several that died at once', async () => {
        const topic = newTopic();
        const ids = Array.from({ length: 6 }, (_, i) => `dead-${i}`);
        let fixed = false;
        const handled: string[] = [];
        await subscribe(topic, 'broken', (_data, envelope) => {
          if (!fixed) throw new PoisonMessageError('cannot be handled yet');
          handled.push(envelope.id);
        });
        await Promise.all(
          ids.map((id) =>
            broker.publish(
              toTenantId('acme'),
              topic,
              { id },
              { event: { id, type: 'conformance.dead' } },
            ),
          ),
        );
        const listed = async () =>
          (await deadLetters(topic, 'broken')).map((m) => m.eventId);
        const deadline = Date.now() + timeout;
        while ((await listed()).length < ids.length && Date.now() < deadline);

        fixed = true;
        expect(
          await broker.redriveDeadMessages(
            topic,
            { subscription: 'broken' },
            2,
          ),
        ).toBe(2);
        await waitFor(() => handled.length === 2, timeout, 'the redriven two');

        expect([...handled, ...(await listed())].sort()).toEqual(ids);
      });

      // Reproduces the bug: every subscription of a topic kept a copy of each
      // dead letter, so one failure was listed for all of them, and a redrive
      // of the one that failed left the other copies behind.
      it('keeps a dead letter once, for the subscription that gave it up', async () => {
        // Arrange: two consumers of one topic, one of them fails.
        const topic = newTopic();
        let fixed = false;
        const redone: string[] = [];
        let handledElsewhere = 0;
        await subscribe(topic, 'healthy', () => {
          handledElsewhere += 1;
        });
        await subscribe(topic, 'broken', (_data, envelope) => {
          if (!fixed) throw new PoisonMessageError('cannot be handled yet');
          redone.push(envelope.id);
        });
        await broker.publish(
          toTenantId('acme'),
          topic,
          { id: 'dead' },
          { event: { id: 'dead', type: 'conformance.dead' } },
        );
        const deadOf = async (subscription: string) =>
          (await deadLetters(topic, subscription)).map((m) => m.eventId);
        const deadline = Date.now() + timeout;
        while (!(await deadOf('broken')).length && Date.now() < deadline);

        // Act
        const listed = [await deadOf('broken'), await deadOf('healthy')];
        fixed = true;
        const redriven = [
          await broker.redriveDeadMessages(
            topic,
            { subscription: 'healthy' },
            10,
          ),
          await broker.redriveDeadMessages(
            topic,
            { subscription: 'broken' },
            10,
          ),
        ];
        await waitFor(() => redone.length === 1, timeout, 'the redriven one');
        // Handled by the other by now, if it had been going to be.
        await sleep(500);

        // Assert: nothing is left for anybody, whoever asks, and the consumer
        // that had handled it was not given it again.
        expect(handledElsewhere).toBe(1);
        expect(listed).toEqual([['dead'], []]);
        expect(redriven).toEqual([0, 1]);
        expect(await deadOf('broken')).toEqual([]);
        await target.expectNoBacklog?.(deadLetterTopic(topic));
      });

      it('redrives the one that is named, and shows every reader all of them', async () => {
        // Arrange
        const topic = newTopic();
        let fixed = false;
        const handled: string[] = [];
        await subscribe(topic, 'broken', (_data, envelope) => {
          if (!fixed) throw new PoisonMessageError('cannot be handled yet');
          handled.push(envelope.id);
        });
        for (const id of ['dead-1', 'dead-2', 'dead-3']) {
          await broker.publish(
            toTenantId('acme'),
            topic,
            { id },
            { event: { id, type: 'conformance.dead' } },
          );
        }
        const deadline = Date.now() + timeout;
        while ((await deadLetters(topic)).length < 3 && Date.now() < deadline);

        // Act: two at the same time, one of them with a smaller page.
        const [all, page] = await Promise.all([
          broker.deadMessages(topic, undefined, 10),
          broker.deadMessages(topic, undefined, 2),
        ]);
        fixed = true;
        const second = all.messages.find((m) => m.eventId === 'dead-2')!;
        const redrive = (id: string) =>
          broker.redriveDeadMessages(topic, { id }, 1);
        const sent = [await redrive('no such id'), await redrive(second.id)];
        await waitFor(() => handled.length === 1, timeout, 'the redriven one');

        // Assert
        expect([all.messages.length, all.more]).toEqual([3, false]);
        expect([page.messages.length, page.more]).toEqual([2, true]);
        expect(sent).toEqual([0, 1]);
        expect(await redrive(second.id)).toBe(0);
        expect(handled).toEqual(['dead-2']);
        expect((await deadLetters(topic)).map((m) => m.eventId).sort()).toEqual(
          ['dead-1', 'dead-3'],
        );
      });

      it('finds nothing where nothing died', async () => {
        const topic = newTopic();
        await subscribe(topic, 'healthy', () => undefined);
        await expect(
          broker.deadMessages(topic, 'healthy', 10),
        ).resolves.toEqual({ messages: [], more: false });
        await expect(
          broker.redriveDeadMessages(topic, { subscription: 'healthy' }, 5),
        ).resolves.toBe(0);
      });
    }

    if (
      (target.redelivery.maxRedeliveryDelayMs ?? 0) >
        target.redelivery.redeliveryDelayMs &&
      maxRedeliveries >= 2
    ) {
      it('doubles the delay between redeliveries', async () => {
        const topic = newTopic();
        const seen: number[] = [];
        await subscribe(topic, 'backoff', () => {
          seen.push(Date.now());
          if (seen.length <= 2) throw new Error('transient');
        });
        await broker.publish(null, topic, { n: 1 });
        await waitFor(
          () => seen.length === 3,
          timeout + budgetMs,
          'two redeliveries',
        );
        const first = seen[1] - seen[0];
        const second = seen[2] - seen[1];
        expect(first).toBeGreaterThanOrEqual(redeliveryDelayMs * 0.8);
        expect(second).toBeGreaterThanOrEqual(
          redeliveryDelay(target.redelivery, 1) * 0.8,
        );
      });
    }

    // An effect split off to a subscription of its own must also get the
    // events still queued when it first runs.
    it('gives a new subscription what the broker still holds, when it asks', async () => {
      const topic = newTopic();
      const bodies = (into: string[]) => (data: Buffer) => {
        into.push(data.toString());
      };
      await subscribe(topic, 'existing', () => undefined);
      await broker.publish(null, topic, { n: 1 });
      const retained: string[] = [];
      const fresh: string[] = [];

      await subscribe(topic, 'retained', bodies(retained), {
        start: 'retained',
      });
      await subscribe(topic, 'fresh', bodies(fresh));
      await broker.publish(null, topic, { n: 2 });

      await waitFor(
        () => retained.length === 2 && fresh.length === 1,
        timeout,
        'both subscriptions',
      );
      expect(retained.sort()).toEqual(['{"n":1}', '{"n":2}']);
      expect(fresh).toEqual(['{"n":2}']);
    });

    it('fans out across subscriptions and shares within one', async () => {
      const topic = newTopic();
      const a: string[] = [];
      const b1: string[] = [];
      const b2: string[] = [];
      await subscribe(topic, 'group-a', (d) => {
        a.push(d.toString());
      });
      await subscribe(topic, 'group-b', (d) => {
        b1.push(d.toString());
      });
      await subscribe(topic, 'group-b', (d) => {
        b2.push(d.toString());
      });
      const sent = Array.from({ length: 10 }, (_, i) => JSON.stringify({ i }));
      for (const m of sent)
        await broker.publish(null, topic, JSON.parse(m) as object);
      await waitFor(
        () => a.length === 10 && b1.length + b2.length === 10,
        timeout * 2,
        'fan-out',
      );
      expect(a.sort()).toEqual([...sent].sort());
      expect([...b1, ...b2].sort()).toEqual([...sent].sort());
    });

    it('keeps each key on one key_shared consumer, in publish order', async () => {
      const topic = newTopic();
      const seen: Array<Array<{ k: string; i: number }>> = [[], []];
      for (const bucket of seen) {
        await subscribe(
          topic,
          'keyed',
          (d) => {
            bucket.push(JSON.parse(d.toString()) as { k: string; i: number });
          },
          { type: 'key_shared' },
        );
      }
      const keys = ['k1', 'k2', 'k3', 'k4'];
      for (let i = 0; i < 5; i += 1) {
        for (const k of keys)
          await broker.publish(null, topic, { k, i }, { key: k });
      }
      await waitFor(
        () => seen[0].length + seen[1].length === 20,
        timeout * 2,
        'keyed delivery',
      );
      for (const k of keys) {
        const holders = seen.filter((b) => b.some((m) => m.k === k));
        expect(holders).toHaveLength(1);
        expect(holders[0].filter((m) => m.k === k).map((m) => m.i)).toEqual([
          0, 1, 2, 3, 4,
        ]);
      }
    });

    it('keeps a key in order when one of its messages fails and is retried', async () => {
      // Arrange: the first message of every key fails once.
      const topic = newTopic();
      const seen: Array<{ k: string; i: number }> = [];
      const failed = new Set<string>();
      for (let c = 0; c < 2; c += 1) {
        await subscribe(
          topic,
          'ordered',
          (d) => {
            const m = JSON.parse(d.toString()) as { k: string; i: number };
            if (m.i === 0 && !failed.has(m.k)) {
              failed.add(m.k);
              throw new Error('transient');
            }
            seen.push(m);
          },
          { type: 'key_shared' },
        );
      }

      // Act
      const keys = ['k1', 'k2', 'k3'];
      for (let i = 0; i < 4; i += 1) {
        for (const k of keys)
          await broker.publish(null, topic, { k, i }, { key: k });
      }
      await waitFor(
        () => seen.length === 12,
        timeout * 2 + redeliveryDelayMs * 4,
        'every keyed message',
      );

      // Assert: the retried message still came first for its key.
      for (const k of keys) {
        expect(seen.filter((m) => m.k === k).map((m) => m.i)).toEqual([
          0, 1, 2, 3,
        ]);
      }
    });

    it('dead-letters a poison message after one attempt', async () => {
      const topic = newTopic();
      let attempts = 0;
      const dead: Buffer[] = [];
      await subscribe(deadLetterTopic(topic), 'dlq-reader', (data) => {
        dead.push(data);
      });
      await subscribe(topic, 'reader', () => {
        attempts += 1;
        throw new PoisonMessageError('cannot be handled');
      });
      await broker.publish(null, topic, { poison: true });
      await waitFor(() => dead.length === 1, timeout, 'dead-lettered poison');
      expect(attempts).toBe(1);
      expect(JSON.parse(dead[0].toString())).toEqual({ poison: true });
    });

    it('retries through a dependency outage without dead-lettering', async () => {
      // Arrange: unavailable for twice the redelivery budget.
      const topic = newTopic();
      const outage = maxRedeliveries * 2 + 2;
      let attempts = 0;
      let handled = 0;
      const dead: Buffer[] = [];
      await subscribe(deadLetterTopic(topic), 'dlq-reader', (data) => {
        dead.push(data);
      });
      await subscribe(topic, 'reader', () => {
        attempts += 1;
        if (attempts <= outage) {
          throw new CapabilityUnavailableError('sink');
        }
        handled += 1;
      });

      // Act
      await broker.publish(null, topic, { during: 'outage' });
      const outageMs = Array.from({ length: outage }, (_, i) =>
        redeliveryDelay(target.redelivery, i),
      ).reduce((a, b) => a + b, 0);
      await waitFor(() => handled === 1, timeout + outageMs, 'recovery');

      // Assert
      expect(attempts).toBe(outage + 1);
      expect(dead).toHaveLength(0);
    });

    it('abandons an attempt at the handler timeout and retries it', async () => {
      const topic = newTopic();
      const signals: AbortSignal[] = [];
      let handled = 0;
      await subscribe(topic, 'reader', (_d, _e, signal) => {
        signals.push(signal);
        if (signals.length === 1) return new Promise<void>(() => {});
        handled += 1;
      });
      await broker.publish(null, topic, { slow: true });
      await waitFor(
        () => handled === 1,
        timeout + target.handlerTimeoutMs + redeliveryDelayMs * 2,
        'retry after the handler timeout',
      );
      expect(signals[0].aborted).toBe(true);
      expect(signals).toHaveLength(2);
    });

    it('stops delivering after close', async () => {
      const topic = newTopic();
      const received: Buffer[] = [];
      const sub = await broker.subscribe(topic, 'reader', (d) => {
        received.push(d);
      });
      await broker.publish(null, topic, { n: 1 });
      await waitFor(() => received.length === 1, timeout, 'first message');
      await sub.close();
      await broker.publish(null, topic, { n: 2 });
      await sleep(1_000);
      expect(received).toHaveLength(1);
    });
  });
}
