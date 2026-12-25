import type Redis from 'ioredis';
import type { RateLimitKey } from '../../../../kernel/keyspace';
import { probeCapability, type CapabilityHealth } from '../../../capability';
import type {
  RateLimitPolicy,
  RateLimitPort,
  RateLimitResult,
} from '../../ratelimit.port';
import {
  assertRateLimitPolicy,
  toRateLimitResult,
} from '../../ratelimit.policy';

/**
 * INCR, then start the window if the key has no expiry (first hit, or a key
 * left without one). Runs as one script, so it is atomic.
 */
const HIT = `
local count = redis.call("incr", KEYS[1])
local ttl = redis.call("ttl", KEYS[1])
if ttl < 0 then
  redis.call("expire", KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}
`;

/** Never below zero, and never a key anew once the window ended. */
const GIVE_BACK = `
if tonumber(redis.call("get", KEYS[1]) or "0") > 0 then
  redis.call("decr", KEYS[1])
end
`;

/** The scripts as commands defined on the client, so they are sent by EVALSHA. */
interface RateLimitCommands {
  rateLimitHit(key: string, windowSeconds: string): Promise<[number, number]>;
  rateLimitGiveBack(key: string): Promise<void>;
}

export class RedisRateLimitAdapter implements RateLimitPort {
  constructor(private readonly redis: Redis) {
    if (!('rateLimitHit' in redis)) {
      redis.defineCommand('rateLimitHit', { numberOfKeys: 1, lua: HIT });
      redis.defineCommand('rateLimitGiveBack', {
        numberOfKeys: 1,
        lua: GIVE_BACK,
      });
    }
  }

  async hit(
    key: RateLimitKey,
    policy: RateLimitPolicy,
  ): Promise<RateLimitResult> {
    assertRateLimitPolicy(policy);
    const [count, ttl] = await (
      this.redis as unknown as RateLimitCommands
    ).rateLimitHit(key, String(policy.windowSeconds));
    return toRateLimitResult(policy, count, ttl);
  }

  async giveBack(key: RateLimitKey): Promise<void> {
    await (this.redis as unknown as RateLimitCommands).rateLimitGiveBack(key);
  }

  async reset(key: RateLimitKey): Promise<void> {
    await this.redis.del(key);
  }

  health(): Promise<CapabilityHealth> {
    return probeCapability('redis', () => this.redis.ping());
  }
}
