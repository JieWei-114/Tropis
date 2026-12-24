import { DynamicModule, Module } from '@nestjs/common';
import type Redis from 'ioredis';
import { adapter, defineCapability } from '../capability';
import {
  REDIS_CLIENT,
  RedisConnectionModule,
} from '../connections/redis/redis-connection.module';
import { DisabledDedupAdapter } from './adapters/disabled/disabled-dedup.adapter';
import { RedisDedupAdapter } from './adapters/redis/redis-dedup.adapter';
import { DedupHealthIndicator } from './dedup.health';
import { DEDUP, type DedupAdapterName, type DedupPort } from './dedup.port';

/** Provides DEDUP (DedupPort), adapter chosen by DEDUP_ADAPTER. */
@Module({})
export class DedupModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (DedupModule.root ??= defineCapability<DedupPort, DedupAdapterName>({
      module: DedupModule,
      capability: 'dedup',
      token: DEDUP,
      selector: 'DEDUP_ADAPTER',
      fallback: 'redis',
      adapters: {
        redis: adapter({
          connection: RedisConnectionModule,
          inject: [REDIS_CLIENT],
          create: (_config, redis: Redis) => new RedisDedupAdapter(redis),
        }),
        disabled: adapter({ create: () => new DisabledDedupAdapter() }),
      },
      exports: [DedupHealthIndicator],
    }));
  }
}
