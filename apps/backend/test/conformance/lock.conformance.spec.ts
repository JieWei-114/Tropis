import Redis from 'ioredis';
import { RedisLockAdapter } from '../../src/infrastructure/lock/adapters/redis/redis-lock.adapter';
import { describeLockPort } from '../../src/infrastructure/lock/__tests__/lock.conformance';
import { defineKey } from '../../src/common/keyspace';
import { describeWithDocker } from '../support/docker';
import { startRedis, type StartedContainer } from '../support/containers';

jest.setTimeout(240_000);

const LEASE = defineKey({
  capability: 'lock',
  module: 'conformance',
  name: 'lease',
  version: 'v1',
});

describeWithDocker('Lock conformance (redis)')(
  'Lock conformance (redis)',
  () => {
    let container: StartedContainer;
    let redis: Redis;

    beforeAll(async () => {
      container = await startRedis();
      redis = new Redis({ host: container.host, port: container.port(6379) });
    });

    afterAll(async () => {
      redis?.disconnect();
      await container?.stop();
    });

    describeLockPort('redis', { make: () => new RedisLockAdapter(redis) });

    it('still gets its lease when the client repeats an acquire whose reply was lost', async () => {
      // Arrange: ioredis re-sends a command after a reconnect; the first
      // send already took the key.
      const retrying = new Proxy(redis, {
        get(target, prop, receiver) {
          if (prop !== 'eval') {
            return Reflect.get(target, prop, receiver) as unknown;
          }
          return async (...args: Parameters<Redis['eval']>) => {
            await target.eval(...args);
            return target.eval(...args);
          };
        },
      });
      const key = LEASE.global(`lost-reply-${Date.now()}`);

      // Act
      const lease = await new RedisLockAdapter(retrying).acquire(key, 5_000);

      // Assert
      expect(lease).not.toBeNull();
      // The key holds this acquire's own token (release through the
      // repeating proxy would run twice, so it is checked directly).
      expect(await redis.get(key)).toBe(lease!.token);
    });
  },
);
