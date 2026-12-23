import {
  DynamicModule,
  Inject,
  Injectable,
  Module,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import { selectAdapter, measured } from '../capability';
import { importWhenSelected } from '../capability/conditional-import';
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
  REALTIME_ADAPTERS,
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
    return (RealtimeModule.root ??= {
      module: RealtimeModule,
      imports: [
        importWhenSelected(
          'REALTIME_ADAPTER',
          'redis',
          'redis',
          RedisCacheConnectionModule,
        ),
      ],
      providers: [
        {
          provide: ADAPTERS,
          inject: [
            ConfigService,
            { token: REDIS_CACHE_CLIENT, optional: true },
          ],
          useFactory: (config: ConfigService, redis?: Redis): Adapters => {
            const adapter = selectAdapter(
              'REALTIME_ADAPTER',
              config.get<string>('REALTIME_ADAPTER'),
              REALTIME_ADAPTERS,
              'redis',
            );
            if (adapter === 'local') {
              return {
                feed: new LocalRealtimeAdapter(),
                presence: new LocalPresenceAdapter(),
              };
            }
            if (!redis)
              throw new Error('REALTIME_ADAPTER=redis requires RedisModule');
            const keys = realtimeKeys();
            return {
              feed: measured(
                'realtime',
                adapter,
                new RedisRealtimeAdapter(redis, keys),
              ),
              presence: measured(
                'presence',
                adapter,
                new RedisPresenceAdapter(redis, keys),
              ),
            };
          },
        },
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
        RealtimeShutdown,
        RealtimeHealthIndicator,
      ],
      exports: [REALTIME, REALTIME_FEED, PRESENCE, RealtimeHealthIndicator],
    });
  }
}
