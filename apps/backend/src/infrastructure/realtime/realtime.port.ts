import type { MessageInitShape } from '@bufbuild/protobuf';
import type { RealtimeEventSchema } from '../../gen/realtime/v1/realtime_pb';
import type { TenantId } from '../../kernel/keyspace';
import type { HealthCheckable } from '../capability';

/**
 * Realtime — what the server tells signed-in clients without being asked.
 * Producers in any role publish through REALTIME; the realtime role, which
 * holds the client connections, reads REALTIME_FEED and hands each client
 * what its rooms receive.
 *
 * Targets are a whole tenant, the holders of some roles in a tenant, or one
 * user of a tenant; there is no broadcast to everyone, so no push crosses
 * tenants. A push carrying data not every member may see (another user's
 * details) targets roles, never the tenant.
 *
 * The contract is proto/realtime/v1: a payload it does not name does not
 * compile.
 */
export const REALTIME = Symbol('REALTIME');

/** The reading side, for the process that holds client connections. */
export const REALTIME_FEED = Symbol('REALTIME_FEED');

/** Who is online, over every process. */
export const PRESENCE = Symbol('PRESENCE');

/** One case of RealtimeEvent.payload; `resync` is the feed's own to send. */
export type RealtimePayload = Extract<
  NonNullable<MessageInitShape<typeof RealtimeEventSchema>['payload']>,
  {
    case:
      | 'userCreated'
      | 'userUpdated'
      | 'notification'
      | 'analyticsDigest'
      | 'trackingBatch';
  }
>;

export interface RealtimePort extends HealthCheckable {
  /** Every open connection of one user of one tenant. */
  publishToUser(
    tenantId: TenantId,
    userId: string,
    payload: RealtimePayload,
  ): Promise<void>;
  /** The tenant's users holding any of `roles`, each connection once. */
  publishToRoles(
    tenantId: TenantId,
    roles: readonly string[],
    payload: RealtimePayload,
  ): Promise<void>;
  /** Every open connection of one tenant. */
  publishToTenant(tenantId: TenantId, payload: RealtimePayload): Promise<void>;
  /**
   * Has every process end its connections of one tenant, now. Not kept: a
   * process that misses it finds them in its next sweep.
   */
  disconnectTenant(tenantId: TenantId): Promise<void>;
}

/** One event as a client gets it. */
export interface FeedMessage {
  /** Its position in the tenant's feed. */
  id: string;
  /** RealtimeEvent as protobuf JSON, its id included. */
  data: string;
}

export interface FeedSubscription {
  /**
   * The newest position this subscriber is past, whether or not the event
   * there was for it. Resuming from it misses nothing.
   */
  readonly position: string;
  /** Replaces what it listens to, e.g. after the user's roles changed. */
  setRooms(rooms: readonly string[]): void;
  close(): void;
}

export interface RealtimeFeed {
  /**
   * Delivers every event published to one of `rooms` from now on. With
   * `after`, the events since that position come first; when some of them
   * are no longer kept, one `resync` event comes instead. In order, each
   * once. Rejects when the store cannot be read.
   */
  subscribe(
    tenantId: TenantId,
    options: { rooms: readonly string[]; after?: string },
    deliver: (message: FeedMessage) => void,
  ): Promise<FeedSubscription>;
  /** Hears every disconnectTenant, whichever process asked for it. */
  onDisconnect(listener: (tenantId: TenantId) => void): Promise<void>;
}

export type OnlineState = 'active' | 'away';

export interface UserPresenceState {
  userId: string;
  state: OnlineState | 'offline';
}

/**
 * Presence is kept per connection and read per user: active when any of the
 * user's connections is, away when all are, offline when there is none. A
 * connection not set again within PRESENCE_TTL_MS no longer counts, so those
 * of a process that died go away by themselves.
 */
export interface PresencePort {
  /** Sets a connection's state, or keeps it alive by setting it again. */
  set(
    tenantId: TenantId,
    userId: string,
    connectionId: string,
    state: OnlineState,
  ): Promise<void>;
  clear(
    tenantId: TenantId,
    userId: string,
    connectionId: string,
  ): Promise<void>;
  /** Everyone online in the tenant. */
  list(tenantId: TenantId): Promise<UserPresenceState[]>;
  /** Hears each user whose state changed, whichever process set it. */
  onChange(
    listener: (tenantId: TenantId, change: UserPresenceState) => void,
  ): Promise<void>;
}

/** How long a connection counts as online after it was last set. */
export const PRESENCE_TTL_MS = 90_000;

/** Events kept per tenant for a client that reconnects. */
export const FEED_HISTORY_LENGTH = 1_000;
/** A feed nothing was published to for this long is dropped. */
export const FEED_HISTORY_TTL_S = 3_600;

export interface RealtimeAdapter extends RealtimePort, RealtimeFeed {
  close(): Promise<void>;
}

export interface PresenceAdapter extends PresencePort {
  close(): Promise<void>;
}

export const REALTIME_ADAPTERS = ['redis', 'local'] as const;
export type RealtimeAdapterName = (typeof REALTIME_ADAPTERS)[number];
