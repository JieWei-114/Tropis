import { DynamicModule, Module } from '@nestjs/common';
import type Redis from 'ioredis';
import { adapter, defineCapability } from '../capability';
import {
  AEROSPIKE_CLIENT,
  AerospikeConnectionModule,
} from '../connections/aerospike/aerospike-connection.module';
import {
  REDIS_CLIENT,
  RedisConnectionModule,
} from '../connections/redis/redis-connection.module';
import {
  AerospikeKvAdapter,
  type AerospikeKvClient,
} from './adapters/aerospike/aerospike-kv.adapter';
import { DisabledKvAdapter } from './adapters/disabled/disabled-kv.adapter';
import { RedisKvAdapter } from './adapters/redis/redis-kv.adapter';
import { KvHealthIndicator } from './kv.health';
import { KV, type KvAdapterName, type KvPort } from './kv.port';

/**
 * Provides KV (KvPort), adapter chosen by KV_ADAPTER. Only the selected
 * adapter's connection is opened: REDIS_CLIENT for `redis`,
 * AEROSPIKE_CLIENT (null when unreachable, reported `down`) for `aerospike`.
 */
@Module({})
export class KvModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (KvModule.root ??= defineCapability<KvPort, KvAdapterName>({
      module: KvModule,
      capability: 'kv',
      token: KV,
      selector: 'KV_ADAPTER',
      fallback: 'redis',
      adapters: {
        redis: adapter({
          connection: RedisConnectionModule,
          inject: [REDIS_CLIENT],
          create: (_config, redis: Redis) => new RedisKvAdapter(redis),
        }),
        aerospike: adapter({
          connection: AerospikeConnectionModule,
          inject: [AEROSPIKE_CLIENT],
          create: (_config, client: AerospikeKvClient | null) =>
            new AerospikeKvAdapter(client),
        }),
        disabled: adapter({ create: () => new DisabledKvAdapter() }),
      },
      exports: [KvHealthIndicator],
    }));
  }
}
