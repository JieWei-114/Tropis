/** Web Locks for Node, as far as the SDK uses them: exclusive, first come. */
export function lockManager() {
  interface Waiter {
    name: string;
    clientId: string;
    run: () => unknown;
    resolve: (value: unknown) => void;
    reject: (reason: Error) => void;
  }
  const held = new Map<string, Waiter>();
  const queue: Waiter[] = [];
  let tabs = 0;
  const aborted = () => new DOMException('aborted', 'AbortError');

  const grant = (waiter: Waiter) => {
    held.set(waiter.name, waiter);
    void Promise.resolve()
      .then(waiter.run)
      .then(waiter.resolve, waiter.reject)
      .finally(() => {
        if (held.get(waiter.name) !== waiter) return; // it was stolen
        held.delete(waiter.name);
        const next = queue.findIndex(({ name }) => name === waiter.name);
        if (next >= 0) grant(queue.splice(next, 1)[0]!);
      });
  };

  return {
    /** Every request counts as another tab's. */
    query: async () => ({
      held: [...held.values()].map(({ name, clientId }) => ({
        name,
        clientId,
      })),
    }),
    request: (name: string, options: LockOptions, run: () => unknown) =>
      new Promise((resolve, reject) => {
        const clientId = `tab-${++tabs}`;
        const waiter = { name, clientId, run, resolve, reject };
        options.signal?.addEventListener('abort', () => {
          const at = queue.indexOf(waiter);
          if (at < 0) return;
          queue.splice(at, 1);
          reject(aborted());
        });
        if (options.steal) {
          held.get(name)?.reject(aborted());
          grant(waiter);
        } else if (held.has(name)) queue.push(waiter);
        else grant(waiter);
      }),
  };
}
