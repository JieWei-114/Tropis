import { capabilityUp, type CapabilityHealth } from '../../capability';
import { InMemoryTtlMap } from '../../capability/__tests__/in-memory-ttl-map';
import type { CacheDriver } from '../cache.port';

export class InMemoryCacheDriver implements CacheDriver {
  private readonly map = new InMemoryTtlMap<string>();

  getRaw(key: string): Promise<string | null> {
    return Promise.resolve(this.map.get(key) ?? null);
  }

  setRaw(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.map.set(key, value, ttlSeconds * 1000);
    return Promise.resolve();
  }

  lease(key: string, lease: string, ttlSeconds: number): Promise<boolean> {
    if (this.map.get(key) !== undefined) return Promise.resolve(false);
    this.map.set(key, lease, ttlSeconds * 1000);
    return Promise.resolve(true);
  }

  setRawIfLeased(
    key: string,
    lease: string,
    value: string,
    ttlSeconds: number,
  ): Promise<boolean> {
    if (this.map.get(key) !== lease) return Promise.resolve(false);
    this.map.set(key, value, ttlSeconds * 1000);
    return Promise.resolve(true);
  }

  del(key: string): Promise<void> {
    this.map.delete(key);
    return Promise.resolve();
  }

  health(): Promise<CapabilityHealth> {
    return Promise.resolve(capabilityUp('memory'));
  }
}
