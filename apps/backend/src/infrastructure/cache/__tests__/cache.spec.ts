import { register } from 'prom-client';
import { defineKey, toTenantId } from '../../../kernel/keyspace';
import { DisabledCacheAdapter } from '../adapters/disabled/disabled-cache.adapter';
import { CACHE_READS_METRIC, CacheClient, jitteredTtl } from '../cache.client';
import {
  CACHE_CODEC_VERSION,
  decodeCacheValue,
  encodeCacheValue,
} from '../cache.codec';
import type { CachePort, CacheDriver } from '../cache.port';
import { describeCachePort } from './cache.conformance';
import { InMemoryCacheDriver } from './in-memory-cache.driver';

describeCachePort('in-memory fake', {
  make: () => new CacheClient(new InMemoryCacheDriver()),
});

const KEY = defineKey({
  capability: 'cache',
  module: 'test',
  name: 'item',
  version: 'v1',
}).forTenant(toTenantId('acme'), '1');

describe('cache codec', () => {
  it('writes a versioned envelope and takes anything else for a miss', () => {
    expect(JSON.parse(encodeCacheValue({ a: 1 }))).toEqual({
      v: CACHE_CODEC_VERSION,
      d: { a: 1 },
    });
    expect(() => encodeCacheValue(undefined)).toThrow(TypeError);
    for (const raw of ['not json', '{"v":99,"d":1}', '"bare"', null]) {
      expect(decodeCacheValue(raw)).toBeUndefined();
    }
    expect(decodeCacheValue('{"v":1,"d":0}')).toBe(0);
  });
});

describe('cache metrics', () => {
  it('counts hits and misses of each key family, whoever the tenant is', async () => {
    const cache = new CacheClient(new InMemoryCacheDriver());
    await cache.getOrLoad(KEY, 10, () => Promise.resolve(1));
    await cache.getOrLoad(KEY, 10, () => Promise.resolve(1));
    await cache.get(KEY);

    const metric = await register.getSingleMetric(CACHE_READS_METRIC)!.get();
    const of = (result: string) =>
      metric.values.find(
        ({ labels }) =>
          labels.cache === 'test.item' && labels.result === result,
      )?.value;
    expect({ hit: of('hit'), miss: of('miss') }).toEqual({ hit: 2, miss: 1 });
  });
});

describe('CacheClient degradation', () => {
  const broken: CacheDriver = {
    getRaw: () => Promise.reject(new Error('down')),
    setRaw: () => Promise.reject(new Error('down')),
    del: () => Promise.reject(new Error('down')),
    lease: () => Promise.reject(new Error('down')),
    setRawIfLeased: () => Promise.reject(new Error('down')),
    health: () => Promise.resolve({ status: 'down', adapter: 'broken' }),
  };

  it('falls back to the loader when the store fails', async () => {
    const cache = new CacheClient(broken);
    await expect(
      cache.getOrLoad(KEY, 10, () => Promise.resolve(42)),
    ).resolves.toBe(42);
    await expect(cache.get(KEY)).rejects.toThrow('down');
  });
});

describe('CacheClient.del', () => {
  // Reproduces the gap: a read after an update joined the load begun before
  // it, and answered with the old value.
  it('lets nobody join a load that began before it', async () => {
    const cache = new CacheClient(new InMemoryCacheDriver());
    let finish!: (value: string) => void;
    const first = cache.getOrLoad(
      KEY,
      10,
      () => new Promise<string>((r) => (finish = r)),
    );
    await new Promise((r) => setImmediate(r));

    await cache.del(KEY);
    const second = cache.getOrLoad(KEY, 10, () => Promise.resolve('new'));

    await expect(second).resolves.toBe('new');
    finish('old');
    await expect(first).resolves.toBe('old');
    await expect(
      cache.getOrLoad(KEY, 10, () => Promise.resolve('new')),
    ).resolves.toBe('new');
  });
});

describe('jitteredTtl', () => {
  it('adds up to a tenth of the TTL, never less than the TTL', () => {
    expect(jitteredTtl(300, () => 0)).toBe(300);
    expect(jitteredTtl(300, () => 0.999)).toBe(329);
    expect(jitteredTtl(5, () => 0.999)).toBe(5);
  });
});

describe('DisabledCacheAdapter', () => {
  const cache: CachePort = new DisabledCacheAdapter();

  it('misses every read and passes getOrLoad to the loader, failures included', async () => {
    const loader = jest.fn().mockResolvedValue({ id: 1 });
    await expect(cache.getOrLoad(KEY, 10, loader)).resolves.toEqual({ id: 1 });
    await expect(cache.getOrLoad(KEY, 10, loader)).resolves.toEqual({ id: 1 });
    expect(loader).toHaveBeenCalledTimes(2);
    await expect(cache.set(KEY, 1, 10)).resolves.toBeUndefined();
    await expect(cache.get(KEY)).resolves.toBeUndefined();
    await expect(cache.del(KEY)).resolves.toBeUndefined();
    expect((await cache.health()).status).toBe('disabled');
    await expect(
      cache.getOrLoad(KEY, 10, () => Promise.reject(new Error('db down'))),
    ).rejects.toThrow('db down');
  });
});
