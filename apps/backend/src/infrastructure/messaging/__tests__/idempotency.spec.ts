import { defineKey } from '../../../kernel/keyspace';
import { InMemoryDedupAdapter } from '../../dedup/__tests__/in-memory-dedup.adapter';
import type { DedupPort } from '../../dedup/dedup.port';
import {
  assertConsumerTimeouts,
  CONSUMER_CLAIM_TTL_SECONDS,
  CONSUMER_SEEN_TTL_SECONDS,
  Idempotency,
} from '../idempotency';
import { deliveryDecision } from '../messaging.delivery';
import {
  MESSAGING_HANDLER_TIMEOUT_MS,
  RetryLaterError,
} from '../messaging.port';
import { inMemoryDedup } from './consumer-harness';

const KEY = defineKey({
  capability: 'dedup',
  module: 'test',
  name: 'event',
  version: 'v1',
});

describe('Idempotency.onceEach', () => {
  it('runs nothing and rethrows when the claims cannot be taken', async () => {
    const dedup = inMemoryDedup();
    dedup.claimStates.mockRejectedValueOnce(new Error('redis down'));
    const idempotency = new Idempotency(dedup as unknown as DedupPort);
    const work = jest.fn(() => Promise.resolve());
    await expect(
      idempotency.onceEach(['a', 'b'], (id) => KEY.global(id), work),
    ).rejects.toThrow('redis down');
    expect(work).not.toHaveBeenCalled();
  });

  it('releases only the claims of its own attempt', async () => {
    const dedup = inMemoryDedup();
    const idempotency = new Idempotency(dedup as unknown as DedupPort);
    await expect(
      idempotency.onceEach(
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
    const idempotency = new Idempotency(dedup as unknown as DedupPort);
    await idempotency.onceEach(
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
    const idempotency = new Idempotency(dedup as unknown as DedupPort);
    const work = jest.fn(() => Promise.resolve());
    await expect(
      idempotency.onceEach(['a'], (id) => KEY.global(id), work),
    ).resolves.toEqual(['a']);
    expect(dedup.releaseMany).not.toHaveBeenCalled();
  });
});

describe('Idempotency timeouts', () => {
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

describe('Idempotency.onceEach with a claim in progress', () => {
  it('retries later instead of acking an event another attempt still holds', async () => {
    // Arrange: a crashed or abandoned attempt still holds the claim.
    const dedup = inMemoryDedup();
    dedup.keys.set(KEY.global('a'), {
      owner: 'crashed-attempt',
      ttl: CONSUMER_CLAIM_TTL_SECONDS,
    });
    const idempotency = new Idempotency(dedup as unknown as DedupPort);
    const work = jest.fn(() => Promise.resolve());

    // Act
    const run = idempotency.onceEach(['a', 'b'], (id) => KEY.global(id), work);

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
    const idempotency = new Idempotency(dedup as unknown as DedupPort);
    const work = jest.fn(() => Promise.resolve());
    await expect(
      idempotency.onceEach(['a', 'b'], (id) => KEY.global(id), work),
    ).resolves.toEqual(['b']);
    expect(work).toHaveBeenCalledWith(['b']);
  });
});

describe('Idempotency.once while the work outlives the claim TTL', () => {
  // Reproduces the gap: an attempt abandoned at the handler timeout kept
  // running, its claim expired after 30 s, and the retry then ran the same
  // work alongside it.
  it('keeps renewing the claim, so the retry waits instead of running too', async () => {
    jest.useFakeTimers();
    try {
      const idempotency = new Idempotency(new InMemoryDedupAdapter());
      let finish!: () => void;
      const slow = idempotency.once(
        KEY.global('a'),
        () => new Promise<void>((resolve) => (finish = resolve)),
      );
      await jest.advanceTimersByTimeAsync(CONSUMER_CLAIM_TTL_SECONDS * 2000);

      const retry = jest.fn(() => Promise.resolve());
      await expect(
        idempotency.once(KEY.global('a'), retry),
      ).rejects.toBeInstanceOf(RetryLaterError);
      expect(retry).not.toHaveBeenCalled();

      finish();
      await expect(slow).resolves.toBe(true);
      // Done: a later redelivery is now skipped as handled.
      await expect(idempotency.once(KEY.global('a'), retry)).resolves.toBe(
        false,
      );
    } finally {
      jest.useRealTimers();
    }
  });
});
