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
local id = redis.call("xadd", KEYS[1], "MAXLEN", "~", ARGV[2], "*", "rooms", ARGV[5], "event", ARGV[6])
redis.call("expire", KEYS[1], ARGV[3])
redis.call("publish", ARGV[1], id .. "\\n" .. ARGV[4] .. "\\n" .. ARGV[5] .. "\\n" .. ARGV[6])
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
 * The feed on Redis: a capped stream per tenant holds the latest events and
 * one pub/sub channel announces each to every process holding clients. Pub/sub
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
  private listening?: Promise<void>;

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

  private async publish(
    tenantId: TenantId,
    rooms: string[],
    payload: RealtimePayload,
  ): Promise<void> {
    if (!rooms.length) return;
    await this.commands.realtimePublish(
      this.keys.feed(tenantId),
      this.keys.feedChannel,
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
    await this.listen();
    return this.hub.subscribe(tenantId, options, deliver);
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

  /** Opens this process's one subscription, on the first client. */
  private listen(): Promise<void> {
    this.listening ??= (async () => {
      const listener = this.redis.duplicate();
      this.listener = listener;
      listener.on('message', (_channel: string, message: string) => {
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
        listener
          .subscribe(this.keys.feedChannel)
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
      await listener.subscribe(this.keys.feedChannel);
    })().catch((err: unknown) => {
      this.listener?.disconnect();
      this.listening = undefined;
      throw err;
    });
    return this.listening;
  }

  health(): Promise<CapabilityHealth> {
    return probeCapability('redis', () => this.redis.ping());
  }

  async close(): Promise<void> {
    await this.listener?.quit().catch(() => undefined);
  }
}
