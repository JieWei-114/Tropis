import { defineKey, toTenantId } from '../../../kernel/keyspace';
import { sleep } from '../../capability/__tests__/conformance-helpers';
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
import { InMemoryBroker } from './in-memory-broker';

async function settled(done: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 200 && !(await done()); i += 1) await sleep(5);
  // Whatever else was on its way.
  await sleep(20);
}

const KEY = defineKey({
  capability: 'dedup',
  module: 'test',
  name: 'event',
  version: 'v1',
});

describe('a redriven event', () => {
  // The seen marker of a handled event is kept for a day; a dead letter can
  // wait longer than that to be redriven.
  it('is handled by the consumer that gave it up, and by no other, also once the others have forgotten it', async () => {
    // Arrange
    const dedup = inMemoryDedup();
    const idempotency = new Idempotency(dedup as unknown as DedupPort);
    const broker = new InMemoryBroker({
      maxRedeliveries: 0,
      redeliveryDelayMs: 1,
    });
    const handled: string[] = [];
    let fixed = false;
    const consume = (name: string, work: () => void) =>
      broker.subscribe('t', name, async (_data, envelope) => {
        await idempotency.once(KEY.global(`${name}-${envelope.id}`), () => {
          work();
          handled.push(name);
          return Promise.resolve();
        });
      });
    await consume('healthy', () => undefined);
    await consume('broken', () => {
      if (!fixed) throw new Error('sink refuses it');
    });
    await broker.publish(toTenantId('acme'), 't', {}, { event: { id: 'e1' } });
    await settled(async () => {
      const { messages } = await broker.deadMessages('t', 'broken', 1);
      return messages.length === 1;
    });
    expect(handled).toEqual(['healthy']);
    dedup.keys.clear();
    fixed = true;

    // Act
    await broker.redriveDeadMessages('t', { subscription: 'broken' }, 1);
    await settled(() => handled.length > 1);

    // Assert
    expect(handled).toEqual(['healthy', 'broken']);
    await broker.close();
  });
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
    expect(() =>
      assertConsumerTimeouts(
        MESSAGING_HANDLER_TIMEOUT_MS,
        CONSUMER_CLAIM_TTL_SECONDS,
        CONSUMER_SEEN_TTL_SECONDS,
      ),
    ).not.toThrow();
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
