import { defineKey } from '../../../kernel/keyspace';
import { CapabilityDisabledError } from '../../capability';
import type { DedupPort } from '../../dedup/dedup.port';
import {
  assertConsumerTimeouts,
  CONSUMER_CLAIM_TTL_SECONDS,
  CONSUMER_SEEN_TTL_SECONDS,
  EventConsumer,
  RESUBSCRIBE_BASE_MS,
  type ConsumerSpec,
} from '../event-consumer';
import { deliveryDecision } from '../messaging.delivery';
import {
  MESSAGING_HANDLER_TIMEOUT_MS,
  RetryLaterError,
  type MessageSubscription,
  type MessagingPort,
} from '../messaging.port';
import { consumerHarness, inMemoryDedup } from './consumer-harness';
import { InMemoryDedupAdapter } from '../../dedup/__tests__/in-memory-dedup.adapter';

const KEY = defineKey({
  capability: 'dedup',
  module: 'test',
  name: 'event',
  version: 'v1',
});

const spec: ConsumerSpec<object> = {
  topic: 'user-events',
  subscription: 'user-sub',
  module: 'test',
  handle: () => Promise.resolve(),
};

function subscription() {
  let stop: (err: unknown) => void = () => undefined;
  const close = jest.fn(() => Promise.resolve());
  const sub: MessageSubscription = {
    close,
    stopped: new Promise((resolve) => (stop = resolve)),
  };
  return { sub, close, stop: (err: unknown) => stop(err) };
}

function consumerWith(subscribe: jest.Mock) {
  return new EventConsumer(
    { subscribe } as unknown as MessagingPort,
    inMemoryDedup() as unknown as DedupPort,
  );
}

describe('EventConsumer.start', () => {
  afterEach(() => jest.useRealTimers());

  it('retries a failed subscribe with backoff and reports down until it succeeds', async () => {
    jest.useFakeTimers();
    const { sub } = subscription();
    const subscribe = jest
      .fn()
      .mockRejectedValueOnce(new Error('broker down'))
      .mockRejectedValueOnce(new Error('broker down'))
      .mockResolvedValue(sub);
    const consumer = consumerWith(subscribe);

    consumer.start(spec);
    await jest.advanceTimersByTimeAsync(0);
    expect((await consumer.health()).status).toBe('down');
    expect(consumer.status()[0]).toMatchObject({
      state: 'retrying',
      failures: 1,
    });

    await jest.advanceTimersByTimeAsync(RESUBSCRIBE_BASE_MS);
    expect(subscribe).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(RESUBSCRIBE_BASE_MS);
    expect(subscribe).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(RESUBSCRIBE_BASE_MS);
    expect(subscribe).toHaveBeenCalledTimes(3);
    expect((await consumer.health()).status).toBe('up');
    await consumer.onModuleDestroy();
  });

  it('resubscribes when a running subscription stops on its own', async () => {
    jest.useFakeTimers();
    const first = subscription();
    const second = subscription();
    const subscribe = jest
      .fn()
      .mockResolvedValueOnce(first.sub)
      .mockResolvedValueOnce(second.sub);
    const consumer = consumerWith(subscribe);

    consumer.start(spec);
    await jest.advanceTimersByTimeAsync(0);
    expect(consumer.status()[0].state).toBe('running');

    first.stop(new Error('receive failed'));
    await jest.advanceTimersByTimeAsync(0);
    expect((await consumer.health()).status).toBe('down');
    await jest.advanceTimersByTimeAsync(RESUBSCRIBE_BASE_MS);
    expect(subscribe).toHaveBeenCalledTimes(2);
    expect(consumer.status()[0].state).toBe('running');
    await consumer.onModuleDestroy();
    expect(second.close).toHaveBeenCalled();
  });

  it('stops retrying once closed', async () => {
    jest.useFakeTimers();
    const subscribe = jest.fn().mockRejectedValue(new Error('down'));
    const consumer = consumerWith(subscribe);
    const handle = consumer.start(spec);
    await jest.advanceTimersByTimeAsync(0);
    await handle.close();
    await jest.advanceTimersByTimeAsync(RESUBSCRIBE_BASE_MS * 100);
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(consumer.status()).toEqual([]);
  });

  it('treats disabled messaging as nothing to run', async () => {
    const subscribe = jest
      .fn()
      .mockRejectedValue(new CapabilityDisabledError('messaging', 'subscribe'));
    const consumer = consumerWith(subscribe);
    consumer.start(spec);
    await Promise.resolve();
    await Promise.resolve();
    expect(consumer.status()[0].state).toBe('disabled');
    expect((await consumer.health()).status).toBe('up');
  });
});

describe('EventConsumer.onceEach', () => {
  it('runs nothing and rethrows when the claims cannot be taken', async () => {
    const dedup = inMemoryDedup();
    dedup.claimStates.mockRejectedValueOnce(new Error('redis down'));
    const consumer = new EventConsumer(
      {} as MessagingPort,
      dedup as unknown as DedupPort,
    );
    const work = jest.fn(() => Promise.resolve());
    await expect(
      consumer.onceEach(['a', 'b'], (id) => KEY.global(id), work),
    ).rejects.toThrow('redis down');
    expect(work).not.toHaveBeenCalled();
  });

  it('releases only the claims of its own attempt', async () => {
    const dedup = inMemoryDedup();
    const consumer = new EventConsumer(
      {} as MessagingPort,
      dedup as unknown as DedupPort,
    );
    await expect(
      consumer.onceEach(
        ['a'],
        (id) => KEY.global(id),
        () => {
          // The claim expired mid-work and another attempt took it.
          dedup.keys.set(KEY.global('a'), {
            owner: 'other-attempt',
            ttl: 30,
          });
          return Promise.reject(new Error('sink down'));
        },
      ),
    ).rejects.toThrow('sink down');
    expect(dedup.keys.get(KEY.global('a'))?.owner).toBe('other-attempt');
  });

  it('claims, commits and releases all keys of a batch in one call each', async () => {
    const dedup = inMemoryDedup();
    const consumer = new EventConsumer(
      {} as MessagingPort,
      dedup as unknown as DedupPort,
    );
    await consumer.onceEach(
      ['a', 'b', 'c'],
      (id) => KEY.global(id),
      () => Promise.resolve(),
    );
    expect(dedup.claimStates).toHaveBeenCalledTimes(1);
    expect(dedup.extendMany).toHaveBeenCalledTimes(1);
    expect(dedup.claim).not.toHaveBeenCalled();
  });

  it('keeps work done when the seen markers cannot be committed', async () => {
    const dedup = inMemoryDedup();
    dedup.extendMany.mockRejectedValueOnce(new Error('redis down'));
    const consumer = new EventConsumer(
      {} as MessagingPort,
      dedup as unknown as DedupPort,
    );
    const work = jest.fn(() => Promise.resolve());
    await expect(
      consumer.onceEach(['a'], (id) => KEY.global(id), work),
    ).resolves.toEqual(['a']);
    expect(dedup.releaseMany).not.toHaveBeenCalled();
  });
});

describe('EventConsumer timeouts', () => {
  it('keeps the handler timeout below the claim TTL below the seen TTL', () => {
    expect(MESSAGING_HANDLER_TIMEOUT_MS).toBeLessThan(
      CONSUMER_CLAIM_TTL_SECONDS * 1000,
    );
    expect(() =>
      assertConsumerTimeouts(
        MESSAGING_HANDLER_TIMEOUT_MS,
        CONSUMER_CLAIM_TTL_SECONDS,
        CONSUMER_SEEN_TTL_SECONDS,
      ),
    ).not.toThrow();
  });

  it('refuses a handler timeout that outlives the claim', () => {
    expect(() => assertConsumerTimeouts(30_000, 30, 3_600)).toThrow(
      /below the consumer claim TTL/,
    );
    expect(() => assertConsumerTimeouts(1_000, 30, 30)).toThrow(
      /below the seen TTL/,
    );
  });
});

describe('EventConsumer failure classes', () => {
  function started() {
    const h = consumerHarness();
    const handle = jest.fn(() => Promise.resolve());
    h.consumer.start({ ...spec, handle });
    return { ...h, handle };
  }

  it('dead-letters a body that is not a JSON object at once', async () => {
    // Arrange
    const h = started();
    await Promise.resolve();

    // Act
    const err = await h.deliver('not an object').catch((e: unknown) => e);

    // Assert
    expect(deliveryDecision(err)).toBe('dead-letter');
    expect(h.handle).not.toHaveBeenCalled();
  });

  it('dead-letters an event without a tenant at once', async () => {
    const h = started();
    await Promise.resolve();
    const err = await h.deliver({ a: 1 }, {}, null).catch((e: unknown) => e);
    expect(deliveryDecision(err)).toBe('dead-letter');
    expect(h.handle).not.toHaveBeenCalled();
  });

  // The event contracts (proto/events/v1): data of the wrong shape cannot be
  // handled by any retry; a field the consumer does not know is a newer
  // publisher's addition and is let through.
  it('dead-letters data that does not match its event contract at once', async () => {
    const h = started();
    await Promise.resolve();
    const err = await h
      .deliver(
        { userId: 42, tenantId: 'acme' },
        { type: 'identity.user.deleted' },
      )
      .catch((e: unknown) => e);
    expect(deliveryDecision(err)).toBe('dead-letter');
    expect((err as Error).message).toMatch(/identity\.user\.deleted/);
    expect(h.handle).not.toHaveBeenCalled();
  });

  it('hands over contracted data with unknown fields as it came, absent fields absent', async () => {
    const h = started();
    await Promise.resolve();
    const sent = { userId: 'u1', tenantId: 'acme', addedLater: true };
    await h.deliver(sent, { type: 'user.deleted' });
    expect(h.handle).toHaveBeenCalledWith(
      expect.objectContaining({ data: sent }),
    );
  });

  it('passes the attempt signal to the handler', async () => {
    const h = started();
    await Promise.resolve();
    await h.deliver({ a: 1 });
    expect(h.handle).toHaveBeenCalledWith(
      expect.objectContaining({
        signal: expect.any(AbortSignal) as unknown,
      }),
    );
  });
});

describe('EventConsumer.onceEach with a claim in progress', () => {
  it('retries later instead of acking an event another attempt still holds', async () => {
    // Arrange: a crashed or abandoned attempt still holds the claim.
    const dedup = inMemoryDedup();
    dedup.keys.set(KEY.global('a'), {
      owner: 'crashed-attempt',
      ttl: CONSUMER_CLAIM_TTL_SECONDS,
    });
    const consumer = new EventConsumer(
      {} as MessagingPort,
      dedup as unknown as DedupPort,
    );
    const work = jest.fn(() => Promise.resolve());

    // Act
    const run = consumer.onceEach(['a', 'b'], (id) => KEY.global(id), work);

    // Assert: nothing runs, nothing is left claimed by this attempt, and
    // the error is retried without spending a redelivery.
    await expect(run).rejects.toBeInstanceOf(RetryLaterError);
    expect(work).not.toHaveBeenCalled();
    expect(dedup.keys.has(KEY.global('b'))).toBe(false);
    expect(deliveryDecision(await run.catch((e: unknown) => e))).toBe('defer');
  });

  it('skips an event whose work already finished', async () => {
    const dedup = inMemoryDedup();
    dedup.keys.set(KEY.global('a'), {
      owner: 'earlier-attempt',
      ttl: CONSUMER_SEEN_TTL_SECONDS,
    });
    const consumer = new EventConsumer(
      {} as MessagingPort,
      dedup as unknown as DedupPort,
    );
    const work = jest.fn(() => Promise.resolve());
    await expect(
      consumer.onceEach(['a', 'b'], (id) => KEY.global(id), work),
    ).resolves.toEqual(['b']);
    expect(work).toHaveBeenCalledWith(['b']);
  });
});

describe('EventConsumer.once while the work outlives the claim TTL', () => {
  // Reproduces the gap: an attempt abandoned at the handler timeout kept
  // running, its claim expired after 30 s, and the retry then ran the same
  // work alongside it.
  it('keeps renewing the claim, so the retry waits instead of running too', async () => {
    jest.useFakeTimers();
    try {
      const consumer = new EventConsumer(
        {} as MessagingPort,
        new InMemoryDedupAdapter(),
      );
      let finish!: () => void;
      const slow = consumer.once(
        KEY.global('a'),
        () => new Promise<void>((resolve) => (finish = resolve)),
      );
      await jest.advanceTimersByTimeAsync(CONSUMER_CLAIM_TTL_SECONDS * 2000);

      const retry = jest.fn(() => Promise.resolve());
      await expect(
        consumer.once(KEY.global('a'), retry),
      ).rejects.toBeInstanceOf(RetryLaterError);
      expect(retry).not.toHaveBeenCalled();

      finish();
      await expect(slow).resolves.toBe(true);
      // Done: a later redelivery is now skipped as handled.
      await expect(consumer.once(KEY.global('a'), retry)).resolves.toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });
});
