import type { TenantId } from '../../../../kernel/keyspace';
import { capabilityUp, type CapabilityHealth } from '../../../capability';
import {
  FeedHub,
  comparePositions,
  encodeEvent,
  type FeedEntry,
  type FeedHistory,
} from '../../feed-hub';
import {
  FEED_HISTORY_LENGTH,
  type FeedMessage,
  type FeedSubscription,
  type RealtimeAdapter,
  type RealtimePayload,
} from '../../realtime.port';
import { roleRoom, tenantRoom, userRoom } from '../../realtime.rooms';

/**
 * The feed inside one process, for a single node: a publish reaches only the
 * clients this process holds, so roles deployed apart select `redis`.
 */
export class LocalRealtimeAdapter implements RealtimeAdapter, FeedHistory {
  private readonly hub = new FeedHub(this);
  private readonly feeds = new Map<TenantId, FeedEntry[]>();
  private readonly disconnectListeners: ((tenantId: TenantId) => void)[] = [];
  private last = { ms: 0, seq: 0 };

  publishToUser(tenantId: TenantId, userId: string, payload: RealtimePayload) {
    return this.publish(tenantId, [userRoom(tenantId, userId)], payload);
  }

  publishToRoles(
    tenantId: TenantId,
    roles: readonly string[],
    payload: RealtimePayload,
  ) {
    return this.publish(
      tenantId,
      roles.map((role) => roleRoom(tenantId, role)),
      payload,
    );
  }

  publishToTenant(tenantId: TenantId, payload: RealtimePayload) {
    return this.publish(tenantId, [tenantRoom(tenantId)], payload);
  }

  disconnectTenant(tenantId: TenantId): Promise<void> {
    for (const listener of this.disconnectListeners) listener(tenantId);
    return Promise.resolve();
  }

  onDisconnect(listener: (tenantId: TenantId) => void): Promise<void> {
    this.disconnectListeners.push(listener);
    return Promise.resolve();
  }

  private publish(
    tenantId: TenantId,
    rooms: string[],
    payload: RealtimePayload,
  ): Promise<void> {
    if (rooms.length) {
      const entry = this.append(tenantId, rooms, encodeEvent(payload));
      this.hub.dispatch(tenantId, entry);
    }
    return Promise.resolve();
  }

  private append(
    tenantId: TenantId,
    rooms: string[],
    event: string,
  ): FeedEntry {
    const ms = Math.max(Date.now(), this.last.ms);
    this.last = { ms, seq: ms === this.last.ms ? this.last.seq + 1 : 0 };
    const entry = { id: `${ms}-${this.last.seq}`, rooms, event };
    const feed = this.feeds.get(tenantId) ?? [];
    feed.push(entry);
    if (feed.length > FEED_HISTORY_LENGTH) feed.shift();
    this.feeds.set(tenantId, feed);
    return entry;
  }

  subscribe(
    tenantId: TenantId,
    options: { rooms: readonly string[]; after?: string },
    deliver: (message: FeedMessage) => void,
  ): Promise<FeedSubscription> {
    return this.hub.subscribe(tenantId, options, deliver);
  }

  position(tenantId: TenantId): Promise<string> {
    const last =
      this.feeds.get(tenantId)?.at(-1) ?? this.append(tenantId, [], '{}');
    return Promise.resolve(last.id);
  }

  after(tenantId: TenantId, id: string): Promise<FeedEntry[] | null> {
    const feed = this.feeds.get(tenantId) ?? [];
    if (!feed.length || comparePositions(feed[0].id, id) > 0) {
      return Promise.resolve(null);
    }
    return Promise.resolve(
      feed.filter((entry) => comparePositions(entry.id, id) > 0),
    );
  }

  health(): Promise<CapabilityHealth> {
    return Promise.resolve(capabilityUp('local'));
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}
