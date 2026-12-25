import type { TenantId } from '../../../../kernel/keyspace';
import type {
  OnlineState,
  PresenceAdapter,
  UserPresenceState,
} from '../../realtime.port';

type Listener = (tenantId: TenantId, change: UserPresenceState) => void;

/**
 * Presence of the connections of this process. Nothing expires: they end with
 * the process that holds this map.
 */
export class LocalPresenceAdapter implements PresenceAdapter {
  private readonly tenants = new Map<
    TenantId,
    Map<string, Map<string, OnlineState>>
  >();
  private readonly listeners: Listener[] = [];

  set(
    tenantId: TenantId,
    userId: string,
    connectionId: string,
    state: OnlineState,
  ): Promise<void> {
    this.change(tenantId, userId, (c) => c.set(connectionId, state));
    return Promise.resolve();
  }

  clear(
    tenantId: TenantId,
    userId: string,
    connectionId: string,
  ): Promise<void> {
    this.change(tenantId, userId, (c) => c.delete(connectionId));
    return Promise.resolve();
  }

  list(tenantId: TenantId): Promise<UserPresenceState[]> {
    return Promise.resolve(
      [...(this.tenants.get(tenantId) ?? [])].map(([userId, connections]) => ({
        userId,
        state: stateOf(connections),
      })),
    );
  }

  onChange(listener: Listener): Promise<void> {
    this.listeners.push(listener);
    return Promise.resolve();
  }

  close(): Promise<void> {
    return Promise.resolve();
  }

  private change(
    tenantId: TenantId,
    userId: string,
    apply: (connections: Map<string, OnlineState>) => void,
  ): void {
    const users =
      this.tenants.get(tenantId) ?? new Map<string, Map<string, OnlineState>>();
    const connections: Map<string, OnlineState> =
      users.get(userId) ?? new Map<string, OnlineState>();
    const before = stateOf(connections);
    apply(connections);
    const state = stateOf(connections);
    if (connections.size) users.set(userId, connections);
    else users.delete(userId);
    if (users.size) this.tenants.set(tenantId, users);
    else this.tenants.delete(tenantId);
    if (state === before) return;
    for (const listener of this.listeners)
      listener(tenantId, { userId, state });
  }
}

function stateOf(
  connections: ReadonlyMap<string, OnlineState>,
): UserPresenceState['state'] {
  const states = [...connections.values()];
  if (!states.length) return 'offline';
  return states.includes('active') ? 'active' : 'away';
}
