import {
  Inject,
  Injectable,
  Module,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { createLogger } from '../../../common/observability/logger';
import { REDIS_CLIENT } from './redis.constants';

export { REDIS_CLIENT };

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

/**
 * Checks that Redis will not evict keys. This one instance holds state,
 * not only cache: token revocations, refresh sessions, locks, dedup claims
 * and rate-limit counters. Under an evicting policy (allkeys-lru, or
 * volatile-* for keys with a TTL, which all of those have) a full Redis
 * would silently drop a revocation, and a revoked token would work again.
 * In production an evicting policy stops the boot; elsewhere it is logged.
 * When the policy cannot be read at boot it is logged and checked again on
 * the next connect.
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

  private report(policy: string | undefined, fail: boolean): void {
    if (policy === undefined || policy === REQUIRED_EVICTION_POLICY) return;
    const message = `Redis maxmemory-policy is ${policy}; it must be ${REQUIRED_EVICTION_POLICY}, or a full Redis drops token revocations, sessions, locks and dedup claims`;
    if (fail) throw new Error(message);
    this.logger.error('eviction-policy-unsafe', message, undefined, {
      'db.redis.maxmemory_policy': policy,
    });
  }
}

@Injectable()
class RedisCleanupService implements OnApplicationShutdown {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async onApplicationShutdown() {
    await this.redis.quit().catch(() => undefined);
  }
}

/**
 * The shared Redis client of the redis adapters (cache, kv, lock,
 * ratelimit, dedup, realtime). Imported by those capability modules only
 * when their adapter selector names `redis`, so a process opens it at most
 * once and only when one of them uses it.
 */
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new Redis({
          host: config.getOrThrow<string>('REDIS_HOST'),
          port: config.getOrThrow<number>('REDIS_PORT'),
          password: config.get<string>('REDIS_PASSWORD') || undefined,
          maxRetriesPerRequest: 3,
          enableReadyCheck: true,
          commandTimeout: REDIS_COMMAND_TIMEOUT_MS,
          connectTimeout: REDIS_CONNECT_TIMEOUT_MS,
        }),
    },
    RedisCleanupService,
    RedisEvictionPolicyCheck,
  ],
  exports: [REDIS_CLIENT],
})
export class RedisConnectionModule {}
