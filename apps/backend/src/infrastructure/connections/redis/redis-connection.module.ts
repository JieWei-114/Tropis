import {
  Inject,
  Injectable,
  Module,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { createLogger } from '../../../kernel/observability/logger';
import { REDIS_CACHE_CLIENT, REDIS_CLIENT } from './redis.constants';

export { REDIS_CACHE_CLIENT, REDIS_CLIENT };

/** Which of the two connections (redis.constants.ts). */
export type RedisRole = 'state' | 'cache';

/**
 * A command that has not answered by then rejects, so a hung Redis fails
 * the caller (which degrades or retries) instead of holding it forever.
 */
export const REDIS_COMMAND_TIMEOUT_MS = 5_000;
export const REDIS_CONNECT_TIMEOUT_MS = 10_000;

/** The only policy under which Redis never deletes a key to free memory. */
export const REQUIRED_EVICTION_POLICY = 'noeviction';

/**
 * The server's maxmemory-policy, or undefined when it cannot be read (a
 * managed Redis that disables CONFIG, or one that is unreachable).
 */
export async function evictionPolicy(
  redis: Pick<Redis, 'config'>,
): Promise<string | undefined> {
  try {
    const reply: unknown = await redis.config('GET', 'maxmemory-policy');
    return Array.isArray(reply) && typeof reply[1] === 'string'
      ? reply[1]
      : undefined;
  } catch {
    return undefined;
  }
}

/** The server's appendonly setting (`yes` / `no`), or undefined when unreadable. */
export async function appendOnly(
  redis: Pick<Redis, 'config'>,
): Promise<string | undefined> {
  try {
    const reply: unknown = await redis.config('GET', 'appendonly');
    return Array.isArray(reply) && typeof reply[1] === 'string'
      ? reply[1]
      : undefined;
  } catch {
    return undefined;
  }
}

/** The host:port a connection role uses (REDIS_<ROLE>_HOST / _PORT). */
export function redisAddress(config: ConfigService, role: RedisRole): string {
  const p = `REDIS_${role.toUpperCase()}_`;
  return `${config.getOrThrow<string>(`${p}HOST`)}:${config.getOrThrow<number>(`${p}PORT`)}`;
}

/**
 * Checks the state Redis. It holds token revocations, refresh sessions,
 * locks, dedup claims, rate-limit counters and the job queues, so:
 *
 * - it must not evict keys. Under an evicting policy (allkeys-lru, or
 *   volatile-* for keys with a TTL, which all of those have) a full Redis
 *   would silently drop a revocation, and a revoked token would work again.
 *   In production an evicting policy stops the boot; elsewhere it is logged.
 *   When the policy cannot be read at boot it is logged and checked again on
 *   the next connect.
 * - in production it should persist (appendonly yes, fsync every second):
 *   without it a restart loses the same keys. Logged as an error, not a
 *   stopped boot, because persistence is the server's configuration and a
 *   managed Redis may persist without reporting it here.
 * - in production it should not be the cache's instance: the cache's
 *   evictions and memory would then hit state. Logged as a warning
 *   (staging may share one on purpose).
 */
@Injectable()
export class RedisEvictionPolicyCheck implements OnApplicationBootstrap {
  private readonly logger = createLogger('redis');

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly config: ConfigService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const production = this.config.get<string>('NODE_ENV') === 'production';
    if (production) await this.checkDurability();
    const policy = await evictionPolicy(this.redis);
    if (policy === undefined) {
      this.logger.warn(
        'eviction-policy-unknown',
        'Could not read maxmemory-policy; it is checked again on the next connect',
      );
      this.redis.once('ready', () => {
        void evictionPolicy(this.redis).then((p) => this.report(p, false));
      });
      return;
    }
    this.report(policy, production);
  }

  private async checkDurability(): Promise<void> {
    if ((await appendOnly(this.redis)) === 'no') {
      this.logger.error(
        'state-not-persisted',
        'The state Redis runs without appendonly: a restart loses token revocations, sessions, locks and queued jobs; set appendonly yes with appendfsync everysec',
        undefined,
        { 'db.redis.appendonly': 'no' },
      );
    }
    const state = redisAddress(this.config, 'state');
    if (state === redisAddress(this.config, 'cache')) {
      this.logger.warn(
        'state-shares-cache',
        'The state and cache Redis are one instance; in production give state its own (REDIS_STATE_HOST)',
        { 'server.address': state },
      );
    }
  }

  private report(policy: string | undefined, fail: boolean): void {
    if (policy === undefined || policy === REQUIRED_EVICTION_POLICY) return;
    const message = `Redis maxmemory-policy is ${policy}; it must be ${REQUIRED_EVICTION_POLICY}, or a full Redis drops token revocations, sessions, locks and dedup claims`;
    if (fail) throw new Error(message);
    this.logger.error('eviction-policy-unsafe', message, undefined, {
      'db.redis.maxmemory_policy': policy,
    });
  }
}

/** The connection of one role, named so `CLIENT LIST` shows which is which. */
export function createRedis(config: ConfigService, role: RedisRole): Redis {
  const p = `REDIS_${role.toUpperCase()}_`;
  return new Redis({
    host: config.getOrThrow<string>(`${p}HOST`),
    port: config.getOrThrow<number>(`${p}PORT`),
    password: config.get<string>(`${p}PASSWORD`) || undefined,
    connectionName: `tropis-${role}`,
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    commandTimeout: REDIS_COMMAND_TIMEOUT_MS,
    connectTimeout: REDIS_CONNECT_TIMEOUT_MS,
  });
}

@Injectable()
class RedisCleanupService implements OnApplicationShutdown {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async onApplicationShutdown() {
    await this.redis.quit().catch(() => undefined);
  }
}

@Injectable()
class RedisCacheCleanupService implements OnApplicationShutdown {
  constructor(@Inject(REDIS_CACHE_CLIENT) private readonly redis: Redis) {}

  async onApplicationShutdown() {
    await this.redis.quit().catch(() => undefined);
  }
}

/**
 * The state Redis connection (REDIS_STATE_*) of the kv, lock, ratelimit and
 * dedup adapters. Imported by those capability modules only when their
 * adapter selector names `redis`, so a process opens it at most once and
 * only when one of them uses it.
 */
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => createRedis(config, 'state'),
    },
    RedisCleanupService,
    RedisEvictionPolicyCheck,
  ],
  exports: [REDIS_CLIENT],
})
export class RedisConnectionModule {}

/**
 * The cache Redis connection (REDIS_CACHE_*) of the cache and realtime
 * adapters; it may evict, so it is not checked like state.
 */
@Module({
  providers: [
    {
      provide: REDIS_CACHE_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => createRedis(config, 'cache'),
    },
    RedisCacheCleanupService,
  ],
  exports: [REDIS_CACHE_CLIENT],
})
export class RedisCacheConnectionModule {}
