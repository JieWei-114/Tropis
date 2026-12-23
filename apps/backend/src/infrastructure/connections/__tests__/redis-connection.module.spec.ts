import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';

const RedisMock = jest.fn().mockImplementation(() => ({
  quit: jest.fn().mockResolvedValue('OK'),
  defineCommand: jest.fn(),
}));
jest.mock('ioredis', () => ({ __esModule: true, default: RedisMock }));

import type { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import { captureLogs } from '../../../kernel/observability/__tests__/harness';
import { envValidationSchema } from '../../../config/env.validation';
import { CacheModule } from '../../cache/cache.module';
import { bullmqConnection } from '../../jobs/adapters/bullmq/bullmq-options';
import {
  REDIS_CLIENT,
  RedisConnectionModule,
  RedisEvictionPolicyCheck,
  createRedis,
} from '../redis/redis-connection.module';

/** Validated config, as the app sees it: unset role keys take REDIS_*. */
const validated = (env: Record<string, string>) =>
  envValidationSchema.validate(
    {
      NODE_ENV: 'development',
      JWT_PRIVATE_KEY: 'x'.repeat(43),
      AUTH_HMAC_KEY: 'x'.repeat(32),
      ...env,
    },
    { allowUnknown: true },
  ).value as Record<string, unknown>;

describe('RedisConnectionModule', () => {
  it('bounds every command and the connect, so a hung Redis fails callers', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [() => validated({ REDIS_HOST: 'localhost' })],
        }),
        RedisConnectionModule,
      ],
    }).compile();
    expect(moduleRef.get(REDIS_CLIENT)).toBeDefined();
    expect(RedisMock).toHaveBeenCalledWith(
      expect.objectContaining({
        commandTimeout: expect.any(Number) as unknown,
        connectTimeout: expect.any(Number) as unknown,
      }),
    );
    await moduleRef.close();
  });

  it('gives state and cache the REDIS_* instance unless each is named', () => {
    expect(validated({ REDIS_HOST: 'r', REDIS_PORT: '6380' })).toMatchObject({
      REDIS_STATE_HOST: 'r',
      REDIS_STATE_PORT: 6380,
      REDIS_CACHE_HOST: 'r',
      REDIS_CACHE_PORT: 6380,
    });
    expect(
      validated({ REDIS_HOST: 'r', REDIS_STATE_HOST: 'state' }),
    ).toMatchObject({ REDIS_STATE_HOST: 'state', REDIS_CACHE_HOST: 'r' });
    // ESO writes empty values for keys Vault leaves empty: still the REDIS_*.
    expect(
      validated({ REDIS_PASSWORD: 'p', REDIS_STATE_PASSWORD: '' }),
    ).toMatchObject({ REDIS_STATE_PASSWORD: 'p', REDIS_CACHE_PASSWORD: 'p' });
  });

  // Reproduces the gap: one Redis held the cache and the state, so a cache
  // tuned to evict (allkeys-lru) would drop token revocations and sessions.
  it('connects the cache to the cache Redis and the job queues to the state Redis', async () => {
    RedisMock.mockClear();
    const env = validated({
      REDIS_STATE_HOST: 'state-redis',
      REDIS_CACHE_HOST: 'cache-redis',
      CACHE_ADAPTER: 'redis',
    });
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [() => env],
        }),
        CacheModule.forRoot(),
      ],
    }).compile();

    expect(
      RedisMock.mock.calls.map(([o]) => (o as { host: string }).host),
    ).toEqual(['cache-redis']);
    expect(
      bullmqConnection({
        get: (k: string) => env[k],
        getOrThrow: (k: string) => env[k],
      } as unknown as ConfigService),
    ).toMatchObject({ host: 'state-redis' });
    await moduleRef.close();
  });
});

// The job queues open their own connection: a server that requires TLS or an
// ACL user would refuse them if they were configured apart from the rest.
it('signs every client in the same way, over verified TLS', () => {
  const env = validated({
    REDIS_USERNAME: 'app',
    REDIS_PASSWORD: 'p',
    REDIS_TLS: 'true',
    REDIS_TLS_CA: 'line1\\nline2',
    REDIS_CACHE_TLS: 'false',
  });
  const config = {
    get: (k: string) => env[k],
    getOrThrow: (k: string) => env[k],
  } as unknown as ConfigService;
  const signedIn = {
    username: 'app',
    password: 'p',
    tls: { rejectUnauthorized: true, ca: 'line1\nline2' },
  };
  RedisMock.mockClear();
  createRedis(config, 'state');
  createRedis(config, 'cache');

  expect(RedisMock.mock.calls[0][0]).toMatchObject(signedIn);
  expect(bullmqConnection(config)).toMatchObject(signedIn);
  expect(RedisMock.mock.calls[1][0]).not.toHaveProperty('tls');
});

describe('RedisEvictionPolicyCheck', () => {
  const check = (
    policy: string | Error,
    nodeEnv: string,
    { appendonly = 'yes', stateHost = 'state', cacheHost = 'cache' } = {},
  ) => {
    const redis = {
      config: jest.fn((_get: string, key: string) =>
        policy instanceof Error
          ? Promise.reject(policy)
          : Promise.resolve(
              key === 'appendonly'
                ? ['appendonly', appendonly]
                : ['maxmemory-policy', policy],
            ),
      ),
      once: jest.fn(),
    };
    const settings: Record<string, unknown> = {
      NODE_ENV: nodeEnv,
      REDIS_STATE_HOST: stateHost,
      REDIS_STATE_PORT: 6379,
      REDIS_CACHE_HOST: cacheHost,
      REDIS_CACHE_PORT: 6379,
    };
    const config = {
      get: (k: string) => settings[k],
      getOrThrow: (k: string) => settings[k],
    } as unknown as ConfigService;
    return {
      redis,
      run: () =>
        new RedisEvictionPolicyCheck(
          redis as unknown as Redis,
          config,
        ).onApplicationBootstrap(),
    };
  };

  it('stops a production boot when Redis may evict state keys', async () => {
    await expect(check('allkeys-lru', 'production').run()).rejects.toThrow(
      /maxmemory-policy is allkeys-lru/,
    );
    await expect(check('volatile-ttl', 'production').run()).rejects.toThrow(
      /must be noeviction/,
    );
  });

  it('accepts noeviction, and only logs an evicting policy outside production', async () => {
    await expect(
      check('noeviction', 'production').run(),
    ).resolves.toBeUndefined();
    await expect(
      check('allkeys-lru', 'development').run(),
    ).resolves.toBeUndefined();
  });

  it('re-checks on the next connect when the policy cannot be read', async () => {
    const { redis, run } = check(new Error('CONFIG disabled'), 'production');
    await expect(run()).resolves.toBeUndefined();
    expect(redis.once).toHaveBeenCalledWith('ready', expect.any(Function));
  });

  it('logs, in production, a state Redis without AOF or shared with the cache', async () => {
    const { records } = captureLogs();
    await check('noeviction', 'production', {
      appendonly: 'no',
      cacheHost: 'state',
    }).run();
    expect(records.map((r) => r.event)).toEqual(
      expect.arrayContaining([
        'redis.state-not-persisted',
        'redis.state-shares-cache',
      ]),
    );
  });

  it('says nothing of a persisted state Redis on its own instance', async () => {
    const { records } = captureLogs();
    await check('noeviction', 'production').run();
    expect(records).toEqual([]);
  });
});
