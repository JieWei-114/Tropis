import { DynamicModule, Module } from '@nestjs/common';
import type Redis from 'ioredis';
import { adapter, defineCapability } from '../capability';
import {
  REDIS_CLIENT,
  RedisConnectionModule,
} from '../connections/redis/redis-connection.module';
import { DisabledRateLimitAdapter } from './adapters/disabled/disabled-ratelimit.adapter';
import { RedisRateLimitAdapter } from './adapters/redis/redis-ratelimit.adapter';
import { RateLimitHealthIndicator } from './ratelimit.health';
import {
  RATE_LIMIT,
  type RateLimitAdapterName,
  type RateLimitPort,
} from './ratelimit.port';

/** Provides RATE_LIMIT (RateLimitPort), adapter chosen by RATE_LIMIT_ADAPTER. */
@Module({})
export class RateLimitModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (RateLimitModule.root ??= defineCapability<
      RateLimitPort,
      RateLimitAdapterName
    >({
      module: RateLimitModule,
      capability: 'ratelimit',
      token: RATE_LIMIT,
      selector: 'RATE_LIMIT_ADAPTER',
      fallback: 'redis',
      adapters: {
        redis: adapter({
          connection: RedisConnectionModule,
          inject: [REDIS_CLIENT],
          create: (_config, redis: Redis) => new RedisRateLimitAdapter(redis),
        }),
        disabled: adapter({ create: () => new DisabledRateLimitAdapter() }),
      },
      exports: [RateLimitHealthIndicator],
    }));
  }
}
