import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';

const RedisMock = jest.fn().mockImplementation(() => ({
  quit: jest.fn().mockResolvedValue('OK'),
}));
jest.mock('ioredis', () => ({ __esModule: true, default: RedisMock }));

import type { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import {
  REDIS_CLIENT,
  RedisConnectionModule,
  RedisEvictionPolicyCheck,
} from '../redis/redis-connection.module';

describe('RedisConnectionModule', () => {
  it('bounds every command and the connect, so a hung Redis fails callers', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [() => ({ REDIS_HOST: 'localhost', REDIS_PORT: 6379 })],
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
});

describe('RedisEvictionPolicyCheck', () => {
  const check = (policy: string | Error, nodeEnv: string) => {
    const redis = {
      config: jest.fn(() =>
        policy instanceof Error
          ? Promise.reject(policy)
          : Promise.resolve(['maxmemory-policy', policy]),
      ),
      once: jest.fn(),
    };
    const config = { get: () => nodeEnv } as unknown as ConfigService;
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
});
