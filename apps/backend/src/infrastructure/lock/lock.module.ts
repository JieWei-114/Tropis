import { DynamicModule, Module } from '@nestjs/common';
import type Redis from 'ioredis';
import { adapter, defineCapability } from '../capability';
import {
  REDIS_CLIENT,
  RedisConnectionModule,
} from '../connections/redis/redis-connection.module';
import { DisabledLockAdapter } from './adapters/disabled/disabled-lock.adapter';
import { RedisLockAdapter } from './adapters/redis/redis-lock.adapter';
import { LockHealthIndicator } from './lock.health';
import { LOCK, type LockAdapterName, type LockPort } from './lock.port';

/** Provides LOCK (LockPort), adapter chosen by LOCK_ADAPTER. */
@Module({})
export class LockModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (LockModule.root ??= defineCapability<LockPort, LockAdapterName>({
      module: LockModule,
      capability: 'lock',
      token: LOCK,
      selector: 'LOCK_ADAPTER',
      fallback: 'redis',
      adapters: {
        redis: adapter({
          connection: RedisConnectionModule,
          inject: [REDIS_CLIENT],
          create: (_config, redis: Redis) => new RedisLockAdapter(redis),
        }),
        disabled: adapter({ create: () => new DisabledLockAdapter() }),
      },
      exports: [LockHealthIndicator],
    }));
  }
}
