import type Redis from 'ioredis';
import type { TenantId } from '../../../../kernel/keyspace';
import {
  PRESENCE_TTL_MS,
  type OnlineState,
  type PresenceAdapter,
  type UserPresenceState,
} from '../../realtime.port';
import type { RealtimeKeys } from '../../realtime.rooms';

/**
 * Sets or clears (empty state) one connection, works out the user's state over
 * all of them and announces it when it changed. One script, so two connections
 * of a user changing at once cannot both miss, or both announce, the change.
 */
const SET = `
local t = redis.call("time")
local now = t[1] * 1000 + math.floor(t[2] / 1000)
local expiry = now + tonumber(ARGV[3])
local function state()
  local best = ""
  local all = redis.call("hgetall", KEYS[1])
  for i = 1, #all, 2 do
    local s, e = string.match(all[i + 1], "^(%a+)|(%d+)$")
    if tonumber(e) <= now then redis.call("hdel", KEYS[1], all[i])
    elseif s == "active" then best = "active"
    elseif best == "" then best = "away" end
  end
  return best
end
local before = state()
if ARGV[2] == "" then redis.call("hdel", KEYS[1], ARGV[1])
else redis.call("hset", KEYS[1], ARGV[1], ARGV[2] .. "|" .. string.format("%.0f", expiry)) end
local after = state()
redis.call("zrem", KEYS[2], ARGV[4])
redis.call("zrem", KEYS[3], ARGV[4])
if after ~= "" then
  local set = after == "active" and KEYS[2] or KEYS[3]
  redis.call("zadd", set, string.format("%.0f", expiry), ARGV[4])
  redis.call("pexpire", set, ARGV[3])
  redis.call("pexpire", KEYS[1], ARGV[3])
end
if before ~= after then
  redis.call("publish", ARGV[5], ARGV[6] .. "\\n" .. (after == "" and "offline" or after) .. "\\n" .. ARGV[4])
end
return after
`;

/** Both sets without the users who stopped counting. */
const LIST = `
local t = redis.call("time")
local now = string.format("%.0f", t[1] * 1000 + math.floor(t[2] / 1000))
return {
  redis.call("zrangebyscore", KEYS[1], "(" .. now, "+inf"),
  redis.call("zrangebyscore", KEYS[2], "(" .. now, "+inf")
}
`;

interface PresenceCommands {
  presenceSet(...args: string[]): Promise<string>;
  presenceList(active: string, away: string): Promise<[string[], string[]]>;
}

/** Presence over every process, on the cache Redis: losing it costs a minute of "offline". */
export class RedisPresenceAdapter implements PresenceAdapter {
  private readonly commands: PresenceCommands;
  private listener?: Redis;

  constructor(
    private readonly redis: Redis,
    private readonly keys: RealtimeKeys,
  ) {
    if (!('presenceSet' in redis)) {
      redis.defineCommand('presenceSet', { numberOfKeys: 3, lua: SET });
      redis.defineCommand('presenceList', { numberOfKeys: 2, lua: LIST });
    }
    this.commands = redis as unknown as PresenceCommands;
  }

  set(
    tenantId: TenantId,
    userId: string,
    connectionId: string,
    state: OnlineState,
  ): Promise<void> {
    return this.write(tenantId, userId, connectionId, state);
  }

  clear(
    tenantId: TenantId,
    userId: string,
    connectionId: string,
  ): Promise<void> {
    return this.write(tenantId, userId, connectionId, '');
  }

  private async write(
    tenantId: TenantId,
    userId: string,
    connectionId: string,
    state: OnlineState | '',
  ): Promise<void> {
    await this.commands.presenceSet(
      this.keys.connections(tenantId, userId),
      this.keys.active(tenantId),
      this.keys.away(tenantId),
      connectionId,
      state,
      String(PRESENCE_TTL_MS),
      userId,
      this.keys.presenceChannel,
      tenantId,
    );
  }

  async list(tenantId: TenantId): Promise<UserPresenceState[]> {
    const [active, away] = await this.commands.presenceList(
      this.keys.active(tenantId),
      this.keys.away(tenantId),
    );
    return [
      ...active.map((userId) => ({ userId, state: 'active' as const })),
      ...away.map((userId) => ({ userId, state: 'away' as const })),
    ];
  }

  async onChange(
    listener: (tenantId: TenantId, change: UserPresenceState) => void,
  ): Promise<void> {
    if (!this.listener) {
      this.listener = this.redis.duplicate();
      this.listener.on('error', () => undefined); // the main client logs the outage
    }
    this.listener.on('message', (_channel: string, message: string) => {
      const [tenantId, state, userId] = message.split('\n');
      listener(tenantId as TenantId, {
        userId,
        state: state as UserPresenceState['state'],
      });
    });
    await this.listener.subscribe(this.keys.presenceChannel);
  }

  async close(): Promise<void> {
    await this.listener?.quit().catch(() => undefined);
  }
}
