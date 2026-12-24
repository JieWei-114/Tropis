import type Redis from 'ioredis';
import { probeCapability, type CapabilityHealth } from '../../../capability';
import type { CacheDriver } from '../../cache.port';

/** The Lua command this store defines on its client (EVALSHA, not EVAL). */
interface CacheCommands {
  cacheSetIfLeased(
    key: string,
    lease: string,
    value: string,
    ttlSeconds: number,
  ): Promise<number>;
}

/** Replaces the key only while it holds the caller's fill lease. */
const SET_IF_LEASED = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
  return 1
end
return 0`;

export class RedisCacheDriver implements CacheDriver {
  constructor(private readonly redis: Redis) {
    if (!('cacheSetIfLeased' in this.redis)) {
      this.redis.defineCommand('cacheSetIfLeased', {
        numberOfKeys: 1,
        lua: SET_IF_LEASED,
      });
    }
  }

  getRaw(key: string): Promise<string | null> {
    return this.redis.get(key);
  }

  async setRaw(key: string, value: string, ttlSeconds: number): Promise<void> {
    await this.redis.set(key, value, 'EX', ttlSeconds);
  }

  async lease(
    key: string,
    lease: string,
    ttlSeconds: number,
  ): Promise<boolean> {
    return (await this.redis.set(key, lease, 'EX', ttlSeconds, 'NX')) === 'OK';
  }

  async setRawIfLeased(
    key: string,
    lease: string,
    value: string,
    ttlSeconds: number,
  ): Promise<boolean> {
    const set = await (this.redis as unknown as CacheCommands).cacheSetIfLeased(
      key,
      lease,
      value,
      ttlSeconds,
    );
    return set === 1;
  }

  async del(key: string): Promise<void> {
    await this.redis.del(key);
  }

  health(): Promise<CapabilityHealth> {
    return probeCapability('redis', () => this.redis.ping());
  }
}
