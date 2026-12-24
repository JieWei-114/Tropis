import {
  DynamicModule,
  Inject,
  Injectable,
  Module,
  OnApplicationShutdown,
} from '@nestjs/common';
import type Redis from 'ioredis';
import { adapter, defineCapability, measured } from '../capability';
import {
  REDIS_CACHE_CLIENT,
  RedisCacheConnectionModule,
} from '../connections/redis/redis-connection.module';
import { LocalPresenceAdapter } from './adapters/local/local-presence.adapter';
import { LocalRealtimeAdapter } from './adapters/local/local-realtime.adapter';
import { RedisPresenceAdapter } from './adapters/redis/redis-presence.adapter';
import { RedisRealtimeAdapter } from './adapters/redis/redis-realtime.adapter';
import { RealtimeHealthIndicator } from './realtime.health';
import {
  PRESENCE,
  REALTIME,
  type RealtimeAdapterName,
  REALTIME_FEED,
  type PresenceAdapter,
  type RealtimeAdapter,
} from './realtime.port';
import { realtimeKeys } from './realtime.rooms';

interface Adapters {
  feed: RealtimeAdapter;
  presence: PresenceAdapter;
}

const ADAPTERS = Symbol('REALTIME_ADAPTER_INSTANCES');

@Injectable()
class RealtimeShutdown implements OnApplicationShutdown {
  constructor(@Inject(ADAPTERS) private readonly adapters: Adapters) {}

  async onApplicationShutdown(): Promise<void> {
    const { feed, presence } = this.adapters;
    await Promise.all([feed.close(), presence.close()]);
  }
}

/**
 * Provides REALTIME (for producers in any role), and REALTIME_FEED and
 * PRESENCE (for the role holding client connections), over the technology
 * REALTIME_ADAPTER names.
 */
@Module({})
export class RealtimeModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (RealtimeModule.root ??= defineCapability<
      Adapters,
      RealtimeAdapterName
    >({
      module: RealtimeModule,
      capability: 'realtime',
      token: ADAPTERS,
      selector: 'REALTIME_ADAPTER',
      fallback: 'redis',
      adapters: {
        // Two ports, each measured under its own name.
        redis: adapter({
          connection: RedisCacheConnectionModule,
          inject: [REDIS_CACHE_CLIENT],
          measured: false,
          create: (_config, redis: Redis) => {
            const keys = realtimeKeys();
            return {
              feed: measured(
                'realtime',
                'redis',
                new RedisRealtimeAdapter(redis, keys),
              ),
              presence: measured(
                'presence',
                'redis',
                new RedisPresenceAdapter(redis, keys),
              ),
            };
          },
        }),
        local: adapter({
          measured: false,
          create: () => ({
            feed: new LocalRealtimeAdapter(),
            presence: new LocalPresenceAdapter(),
          }),
        }),
      },
      providers: [RealtimeShutdown],
      exports: [
        {
          provide: REALTIME,
          inject: [ADAPTERS],
          useFactory: ({ feed }: Adapters) => feed,
        },
        { provide: REALTIME_FEED, useExisting: REALTIME },
        {
          provide: PRESENCE,
          inject: [ADAPTERS],
          useFactory: ({ presence }: Adapters) => presence,
        },
        RealtimeHealthIndicator,
      ],
    }));
  }
}
