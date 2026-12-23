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
