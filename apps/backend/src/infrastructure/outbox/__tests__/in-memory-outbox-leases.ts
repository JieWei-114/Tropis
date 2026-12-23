import { randomUUID } from 'crypto';
import { InMemoryTtlMap } from '../../capability/__tests__/in-memory-ttl-map';
import type { AggregateLease, OutboxLeases } from '../outbox.leases';

/** OutboxLeases over a map, for the relay's unit tests. */
export class InMemoryOutboxLeases implements Pick<OutboxLeases, 'acquire'> {
  private readonly owners = new InMemoryTtlMap<string>();

  acquire(id: string, ttlMs: number): Promise<AggregateLease | null> {
    if (this.owners.has(id)) return Promise.resolve(null);
    const token = randomUUID();
    this.owners.set(id, token, ttlMs);
    const whileMine = (act: () => void) => {
      const mine = this.owners.get(id) === token;
      if (mine) act();
      return Promise.resolve(mine);
    };
    return Promise.resolve({
      renew: (next) => whileMine(() => this.owners.set(id, token, next)),
      release: () => whileMine(() => this.owners.delete(id)),
    });
  }
}
