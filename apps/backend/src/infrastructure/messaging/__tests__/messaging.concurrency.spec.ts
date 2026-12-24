import { KeyedLimiter } from '../messaging.concurrency';

function deferred() {
  let resolve!: () => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

describe('KeyedLimiter', () => {
  it('rejects a limit that is not a positive integer', () => {
    expect(() => new KeyedLimiter(0)).toThrow(/positive integer/);
    expect(() => new KeyedLimiter(1.5)).toThrow(/positive integer/);
  });

  it('runs tasks of one key in order, even after one fails', async () => {
    // Arrange
    const limiter = new KeyedLimiter(4);
    const first = deferred();
    const order: string[] = [];

    // Act
    const a1 = limiter.run('a', async () => {
      order.push('a1 start');
      await first.promise;
    });
    void limiter.run('a', () => {
      order.push('a2');
      return Promise.resolve();
    });
    void limiter.run('b', () => {
      order.push('b1');
      return Promise.resolve();
    });
    await tick();
    first.reject(new Error('boom'));
    await expect(a1).rejects.toThrow('boom');
    await limiter.drain();

    // Assert
    expect(order).toEqual(['a1 start', 'b1', 'a2']);
    expect(limiter.size).toBe(0);
  });

  it('makes acquire() wait while the limit is reached', async () => {
    // Arrange
    const limiter = new KeyedLimiter(1);
    const task = deferred();
    void limiter.run('a', () => task.promise);
    let acquired = false;

    // Act
    void limiter.acquire().then(() => {
      acquired = true;
    });
    await tick();
    const before = acquired;
    task.resolve();
    await tick();

    // Assert
    expect(before).toBe(false);
    expect(acquired).toBe(true);
  });

  it('releases waiting acquire() calls on close', async () => {
    const limiter = new KeyedLimiter(1);
    void limiter.run('a', () => new Promise<void>(() => undefined));
    let acquired = false;
    void limiter.acquire().then(() => {
      acquired = true;
    });
    limiter.releaseWaiters();
    await tick();
    expect(acquired).toBe(true);
  });
});

describe('KeyedLimiter between tenants', () => {
  it('gives the next free slot to the tenant that waited, not to the flood', async () => {
    // Arrange: one tenant fills both slots and queues four more.
    const limiter = new KeyedLimiter(2, 8);
    const started: string[] = [];
    const running = new Map<string, ReturnType<typeof deferred>>();
    const accept = (name: string, tenant: string) => {
      const task = deferred();
      running.set(name, task);
      void limiter.run(
        name,
        () => {
          started.push(name);
          return task.promise;
        },
        tenant,
      );
    };
    for (const n of [1, 2, 3, 4, 5, 6]) accept(`flood-${n}`, 'loud');
    accept('small-1', 'quiet');
    await tick();
    expect(started).toEqual(['flood-1', 'flood-2']);

    // Act
    running.get('flood-1')!.resolve();
    await tick();
    running.get('flood-2')!.resolve();
    await tick();

    // Assert: the quiet tenant waited for one turn, not for the queue.
    expect(started).toEqual(['flood-1', 'flood-2', 'flood-3', 'small-1']);
  });

  it('never runs more than the limit, and keeps a key in order across tenants', async () => {
    const limiter = new KeyedLimiter(2, 100);
    const order: string[] = [];
    let running = 0;
    let most = 0;
    for (let i = 0; i < 60; i += 1) {
      const key = `k${i % 3}`;
      void limiter.run(
        key,
        async () => {
          running += 1;
          most = Math.max(most, running);
          await tick();
          order.push(`${key}:${i}`);
          running -= 1;
        },
        `t${i % 7}`,
      );
    }

    await limiter.drain();

    expect(most).toBe(2);
    for (const key of ['k0', 'k1', 'k2']) {
      const seen = order
        .filter((o) => o.startsWith(`${key}:`))
        .map((o) => Number(o.split(':')[1]));
      expect(seen).toEqual([...seen].sort((a, b) => a - b));
      expect(seen).toHaveLength(20);
    }
  });

  it('accepts messages up to its window, then stops the receive loop', async () => {
    const limiter = new KeyedLimiter(1, 3);
    const first = deferred();
    void limiter.run('a', () => first.promise);
    void limiter.run('b', () => Promise.resolve());
    void limiter.run('c', () => Promise.resolve());
    let admitted = false;
    void limiter.acquire().then(() => (admitted = true));
    await tick();
    expect(admitted).toBe(false);

    first.resolve();
    await tick();

    expect(admitted).toBe(true);
  });
});
