/**
 * Bounded, key-ordered concurrency for one subscription's receive loop.
 *
 * Up to `limit` messages are being settled at once. Messages that share an
 * ordering key run one after another in arrival order (a later one starts
 * only once the earlier one is settled, retries included), so a `key_shared`
 * subscription keeps its per-key order while different keys run in
 * parallel. A `shared` subscription gives every message its own key; an
 * `exclusive` or `failover` one gives them all the same key, which keeps
 * the whole stream in order.
 *
 * The receive loop calls `acquire()` before it receives: it resolves once
 * fewer than `limit` messages are in flight, so the loop stops pulling from
 * the broker while the limit is reached (the broker's receive queue holds
 * the rest) and the work in memory stays bounded.
 */
export class KeyedLimiter {
  private readonly tails = new Map<string, Promise<void>>();
  private readonly inFlight = new Set<Promise<void>>();
  private waiters: Array<() => void> = [];

  constructor(readonly limit: number) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error(
        `Consumer concurrency must be a positive integer, got ${limit}`,
      );
    }
  }

  /** Messages accepted and not yet settled. */
  get size(): number {
    return this.inFlight.size;
  }

  /** Resolves when one more message may be accepted. */
  acquire(): Promise<void> {
    if (this.inFlight.size < this.limit) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  /**
   * Runs `task` after every earlier task of `key` has settled. The returned
   * promise settles with the task; a task that rejects does not stop the
   * next task of its key.
   */
  run(key: string, task: () => Promise<void>): Promise<void> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    // `previous` never rejects (it is the settled form of the earlier task).
    const current = previous.then(task);
    const tail = current.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(key, tail);
    this.inFlight.add(tail);
    void tail.then(() => {
      this.inFlight.delete(tail);
      if (this.tails.get(key) === tail) this.tails.delete(key);
      this.waiters.shift()?.();
    });
    return current;
  }

  /** Resolves once every accepted task has settled. */
  async drain(): Promise<void> {
    while (this.inFlight.size) {
      await Promise.all([...this.inFlight]);
    }
  }

  /** Releases every pending acquire() (used when the subscription closes). */
  releaseWaiters(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const wake of waiters) wake();
  }
}

/** Default messages in flight per subscription (MESSAGING_CONSUMER_CONCURRENCY). */
export const DEFAULT_CONSUMER_CONCURRENCY = 16;
