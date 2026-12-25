import type Redis from 'ioredis';
import type { TenantId } from '../../../../kernel/keyspace';
import { createLogger } from '../../../../kernel/observability';
import { probeCapability, type CapabilityHealth } from '../../../capability';
import {
  FeedHub,
  comparePositions,
  encodeEvent,
  type FeedEntry,
  type FeedHistory,
} from '../../feed-hub';
import {
  FEED_HISTORY_LENGTH,
  FEED_HISTORY_TTL_S,
  type FeedMessage,
  type FeedSubscription,
  type RealtimeAdapter,
  type RealtimePayload,
} from '../../realtime.port';
import {
  roleRoom,
  tenantRoom,
  userRoom,
  type RealtimeKeys,
} from '../../realtime.rooms';

/**
 * Keeps the event and announces it, in one step: written apart, two
 * publishers could announce in the other order than they stored, and a client
 * past the later one would never be given the earlier.
 */
const PUBLISH = `
local id = redis.call("xadd", KEYS[1], "MAXLEN", "~", ARGV[1], "*", "rooms", ARGV[4], "event", ARGV[5])
redis.call("expire", KEYS[1], ARGV[2])
redis.call("spublish", KEYS[1], id .. "\\n" .. ARGV[3] .. "\\n" .. ARGV[4] .. "\\n" .. ARGV[5])
return id
`;

/**
 * The newest position. An empty feed gets a marker entry nobody listens to,
 * so a client that reconnects to a quiet tenant resumes from it instead of
 * being told to refetch everything.
 */
const POSITION = `
local last = redis.call("xrevrange", KEYS[1], "+", "-", "COUNT", 1)
local id
if #last == 0 then
  id = redis.call("xadd", KEYS[1], "*", "rooms", "[]", "event", "{}")
else
  id = last[1][1]
end
redis.call("expire", KEYS[1], ARGV[1])
return id
`;

interface FeedCommands {
  realtimePublish(key: string, ...args: string[]): Promise<string>;
  realtimePosition(key: string, ttl: string): Promise<string>;
}

type StreamRow = [id: string, fields: string[]];

/**
 * The feed on Redis: a capped stream per tenant holds the latest events and a
 * sharded pub/sub channel (SPUBLISH, Redis 7) announces each to the processes
 * holding clients of that tenant. One channel for everyone would hand every
 * event to every process, so adding processes would add work to all of them;
 * and classic pub/sub also copies each message to every node of a cluster,
 * where a sharded channel stays on one shard. Pub/sub
 * alone would lose what is published while a client or a process reconnects;
 * reading only the stream would need a blocking connection per tenant.
 *
 * On the cache Redis, which may evict: a lost stream costs the clients a
 * refetch (`resync`), nothing else.
 */
export class RedisRealtimeAdapter implements RealtimeAdapter, FeedHistory {
  private readonly logger = createLogger('realtime');
  private readonly hub = new FeedHub(this);
  private readonly commands: FeedCommands;
  private listener?: Redis;
  private hearsDisconnects = false;
  private readonly channels = new Map<
    TenantId,
    { clients: number; ready: Promise<void> }
  >();

  constructor(
    private readonly redis: Redis,
    private readonly keys: RealtimeKeys,
  ) {
    if (!('realtimePublish' in redis)) {
      redis.defineCommand('realtimePublish', {
        numberOfKeys: 1,
        lua: PUBLISH,
      });
      redis.defineCommand('realtimePosition', {
        numberOfKeys: 1,
        lua: POSITION,
      });
    }
    this.commands = redis as unknown as FeedCommands;
  }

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

  async disconnectTenant(tenantId: TenantId): Promise<void> {
    await this.redis.publish(this.keys.disconnectChannel, tenantId);
  }

  async onDisconnect(listener: (tenantId: TenantId) => void): Promise<void> {
    const connection = this.connection();
    connection.on('message', (_channel: string, tenantId: string) =>
      listener(tenantId as TenantId),
    );
    this.hearsDisconnects = true;
    await this.listenForDisconnects();
  }

  private async listenForDisconnects(): Promise<void> {
    if (!this.hearsDisconnects) return;
    await this.listener?.subscribe(this.keys.disconnectChannel);
  }

  private async publish(
    tenantId: TenantId,
    rooms: string[],
    payload: RealtimePayload,
  ): Promise<void> {
    if (!rooms.length) return;
    await this.commands.realtimePublish(
      this.keys.feed(tenantId),
      String(FEED_HISTORY_LENGTH),
      String(FEED_HISTORY_TTL_S),
      tenantId,
      JSON.stringify(rooms),
      encodeEvent(payload),
    );
  }

  async subscribe(
    tenantId: TenantId,
    options: { rooms: readonly string[]; after?: string },
    deliver: (message: FeedMessage) => void,
  ): Promise<FeedSubscription> {
    const leave = await this.join(tenantId);
    let subscription: FeedSubscription;
    try {
      subscription = await this.hub.subscribe(tenantId, options, deliver);
    } catch (err) {
      leave();
      throw err;
    }
    return {
      get position() {
        return subscription.position;
      },
      setRooms: (rooms) => subscription.setRooms(rooms),
      close: () => {
        subscription.close();
        leave();
      },
    };
  }

  position(tenantId: TenantId): Promise<string> {
    return this.commands.realtimePosition(
      this.keys.feed(tenantId),
      String(FEED_HISTORY_TTL_S),
    );
  }

  async after(tenantId: TenantId, id: string): Promise<FeedEntry[] | null> {
    const key = this.keys.feed(tenantId);
    const rows = await this.redis.xrange(key, `(${id}`, '+');
    // Read second: the oldest entry only ever moves forward, so if `id` is
    // still covered now, it was when the rows were read.
    const [oldest] = await this.redis.xrange(key, '-', '+', 'COUNT', 1);
    if (!oldest || comparePositions(oldest[0], id) > 0) return null;
    return (rows as StreamRow[]).map(([entryId, fields]) => ({
      id: entryId,
      rooms: JSON.parse(fields[1]) as string[],
      event: fields[3],
    }));
  }

  /**
   * Listens to the tenant's channel while it has a client here. Counted, so
   * the first client subscribes and the last one to leave unsubscribes; both
   * go over one connection, which keeps them in the order they were sent.
   */
  private async join(tenantId: TenantId): Promise<() => void> {
    let channel = this.channels.get(tenantId);
    if (!channel) {
      channel = { clients: 0, ready: this.listen(tenantId) };
      this.channels.set(tenantId, channel);
    }
    const joined = channel;
    joined.clients += 1;
    let left = false;
    const leave = () => {
      if (left) return;
      left = true;
      joined.clients -= 1;
      if (joined.clients > 0) return;
      // After a failed subscribe another client may have started over.
      if (this.channels.get(tenantId) !== joined) return;
      this.channels.delete(tenantId);
      this.listener
        ?.sunsubscribe(this.keys.feed(tenantId))
        .catch(() => undefined); // disconnected: nothing left to stop
    };
    try {
      await joined.ready;
    } catch (err) {
      if (this.channels.get(tenantId) === joined) {
        this.channels.delete(tenantId);
      }
      throw err;
    }
    return leave;
  }

  private async listen(tenantId: TenantId): Promise<void> {
    await this.connection().ssubscribe(this.keys.feed(tenantId));
  }

  /** This process's one listening connection, opened when first needed. */
  private connection(): Redis {
    if (this.listener) return this.listener;
    const listener = this.redis.duplicate();
    this.listener = listener;
    listener.on('smessage', (_channel: string, message: string) => {
      const [id, tenantId, rooms, event] = message.split('\n');
      this.hub.dispatch(tenantId as TenantId, {
        id,
        rooms: JSON.parse(rooms) as string[],
        event,
      });
    });
    // Subscribed again before reading the gap: ioredis would do it too,
    // but does not say when it is done.
    listener.on('ready', () => {
      Promise.all([
        this.listenForDisconnects(),
        ...[...this.channels.keys()].map((id) => this.listen(id)),
      ])
        .then(() => this.hub.catchUp())
        .catch((err: unknown) =>
          this.logger.warn(
            'feed-resubscribe-failed',
            'Realtime feed subscription failed; retried on the next connect',
            {},
            err,
          ),
        );
    });
    listener.on('error', () => undefined); // the main client logs the outage
    return listener;
  }

  health(): Promise<CapabilityHealth> {
    return probeCapability('redis', () => this.redis.ping());
  }

  async close(): Promise<void> {
    await this.listener?.quit().catch(() => undefined);
  }
}
