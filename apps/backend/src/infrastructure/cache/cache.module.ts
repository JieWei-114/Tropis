import { DynamicModule, Module } from '@nestjs/common';
import type Redis from 'ioredis';
import { adapter, defineCapability, measured } from '../capability';
import {
  REDIS_CACHE_CLIENT,
  RedisCacheConnectionModule,
} from '../connections/redis/redis-connection.module';
import { DisabledCacheAdapter } from './adapters/disabled/disabled-cache.adapter';
import { RedisCacheDriver } from './adapters/redis/redis-cache.driver';
import { CacheClient } from './cache.client';
import { CacheHealthIndicator } from './cache.health';
import { CACHE, type CacheAdapterName, type CachePort } from './cache.port';

/**
 * Provides CACHE (CachePort), adapter chosen by CACHE_ADAPTER. The redis
 * adapter reuses the cache Redis connection (REDIS_CACHE_CLIENT).
 */
@Module({})
export class CacheModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (CacheModule.root ??= defineCapability<CachePort, CacheAdapterName>({
      module: CacheModule,
      capability: 'cache',
      token: CACHE,
      selector: 'CACHE_ADAPTER',
      fallback: 'redis',
      adapters: {
        redis: adapter({
          connection: RedisCacheConnectionModule,
          inject: [REDIS_CACHE_CLIENT],
          // The driver is measured, not the client: getOrLoad includes the
          // caller's loader.
          measured: false,
          create: (_config, redis: Redis) =>
            new CacheClient(
              measured('cache', 'redis', new RedisCacheDriver(redis)),
            ),
        }),
        disabled: adapter({ create: () => new DisabledCacheAdapter() }),
      },
      exports: [CacheHealthIndicator],
    }));
  }
}
