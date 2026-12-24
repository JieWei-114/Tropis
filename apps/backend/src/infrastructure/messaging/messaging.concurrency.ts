interface Entry {
  key: string;
  tenant: string;
  task: () => Promise<void>;
  resolve: () => void;
  reject: (err: unknown) => void;
}

/**
 * Bounded, key-ordered, tenant-fair concurrency for one subscription's
 * receive loop.
 *
 * Up to `limit` messages are handled at once. Messages that share an
 * ordering key run one after another in arrival order (a later one starts
 * only once the earlier one is settled, retries included), so a `key_shared`
 * subscription keeps its per-key order while different keys run in
 * parallel. A `shared` subscription gives every message its own key; an
 * `exclusive` or `failover` one gives them all the same key, which keeps
 * the whole stream in order.
 *
 * A free slot goes to the tenants in turn (round robin), not to the oldest
 * message: first come, first served would let one tenant's burst hold every
 * slot while the others wait behind it. To have something to choose from,
 * the loop takes in up to `window` messages, more than it handles. Fairness
 * reaches as far as the window: a burst longer than that still delays the
 * messages the broker holds behind it, so a wider window is fairer and
 * costs memory, and more redeliveries when the process dies.
 *
 * The receive loop calls `acquire()` before it receives: it resolves once
 * fewer than `window` messages are accepted, so the work in memory stays
 * bounded and the broker holds the rest.
 */
export class KeyedLimiter {
  /** Per key with an accepted message: those behind the one at its head. */
  private readonly keys = new Map<string, Entry[]>();
  /** Per tenant: messages free to run. Map order is whose turn is next. */
  private readonly ready = new Map<string, Entry[]>();
  private running = 0;
  private accepted = 0;
  private waiters: Array<() => void> = [];
  private idle: Array<() => void> = [];

  constructor(
    readonly limit: number,
    readonly window: number = limit,
  ) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error(
        `Consumer concurrency must be a positive integer, got ${limit}`,
      );
    }
    if (!Number.isInteger(window) || window < limit) {
      throw new Error(
        `The consumer window must be an integer of at least the concurrency (${limit}), got ${window}`,
      );
    }
  }

  /** Messages accepted and not yet settled. */
  get size(): number {
    return this.accepted;
  }

  /** Resolves when one more message may be accepted. */
  acquire(): Promise<void> {
    if (this.accepted < this.window) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  /**
   * Runs `task` after every earlier task of `key` has settled and `tenant`
   * has its turn. The returned promise settles with the task; a task that
   * rejects does not stop the next task of its key.
   */
  run(key: string, task: () => Promise<void>, tenant = ''): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const entry: Entry = { key, tenant, task, resolve, reject };
      this.accepted += 1;
      const behind = this.keys.get(key);
      if (behind) behind.push(entry);
      else {
        this.keys.set(key, []);
        this.offer(entry);
      }
      this.fill();
    });
  }

  /** Resolves once every accepted task has settled. */
  drain(): Promise<void> {
    if (this.accepted === 0) return Promise.resolve();
    return new Promise((resolve) => this.idle.push(resolve));
  }

  /** Releases every pending acquire() (used when the subscription closes). */
  releaseWaiters(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const wake of waiters) wake();
  }

  private offer(entry: Entry): void {
    const waiting = this.ready.get(entry.tenant);
    if (waiting) waiting.push(entry);
    else this.ready.set(entry.tenant, [entry]);
  }

  private fill(): void {
    while (this.running < this.limit) {
      const turn = this.ready.entries().next();
      if (turn.done) return;
      const [tenant, waiting] = turn.value;
      const entry = waiting.shift()!;
      // Removed and added again: the tenant goes to the back of the line.
      this.ready.delete(tenant);
      if (waiting.length > 0) this.ready.set(tenant, waiting);
      this.start(entry);
    }
  }

  private start(entry: Entry): void {
    this.running += 1;
    void (async () => {
      try {
        await entry.task();
        entry.resolve();
      } catch (err) {
        entry.reject(err);
      }
      this.settled(entry);
    })();
  }

  private settled({ key }: Entry): void {
    this.running -= 1;
    this.accepted -= 1;
    const next = this.keys.get(key)?.shift();
    if (next) this.offer(next);
    else this.keys.delete(key);
    this.fill();
    this.waiters.shift()?.();
    if (this.accepted > 0) return;
    const idle = this.idle;
    this.idle = [];
    for (const done of idle) done();
  }
}

/** Default messages in flight per subscription (MESSAGING_CONSUMER_CONCURRENCY). */
export const DEFAULT_CONSUMER_CONCURRENCY = 16;

/**
 * Messages a subscription takes in per message it handles at once: what it
 * can choose between when it shares its slots out to the tenants.
 */
export const CONSUMER_WINDOW_FACTOR = 4;
