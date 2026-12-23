import Redis from 'ioredis';
import { RedisDedupAdapter } from '../../src/infrastructure/dedup/adapters/redis/redis-dedup.adapter';
import { describeDedupPort } from '../../src/infrastructure/dedup/__tests__/dedup.conformance';
import { defineKey } from '../../src/common/keyspace';
import { describeWithDocker } from './docker';
import { startRedis, type StartedContainer } from './containers';

jest.setTimeout(240_000);

const EVENT = defineKey({
  capability: 'dedup',
  module: 'conformance',
  name: 'lost-reply',
  version: 'v1',
});

describeWithDocker('Dedup conformance (redis)')(
  'Dedup conformance (redis)',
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

    describeDedupPort('redis', { make: () => new RedisDedupAdapter(redis) });

    it('keeps its own claim when the client repeats a claim whose reply was lost', async () => {
      // Arrange: ioredis re-sends a pipeline after a reconnect; the first
      // send already wrote the marker.
      const retrying = new Proxy(redis, {
        get(target, prop, receiver) {
          if (prop !== 'pipeline') {
            return Reflect.get(target, prop, receiver) as unknown;
          }
          return () => {
            const first = target.pipeline();
            const second = target.pipeline();
            const both = {
              eval: (...args: unknown[]) => {
                (first.eval as (...a: unknown[]) => unknown)(...args);
                (second.eval as (...a: unknown[]) => unknown)(...args);
                return both;
              },
              exec: async () => {
                await first.exec();
                return second.exec();
              },
            };
            return both;
          };
        },
      });
      const key = EVENT.global(`lost-reply-${Date.now()}`);

      // Act
      const won = await new RedisDedupAdapter(retrying).claimMany(
        [key],
        30,
        'attempt-1',
      );

      // Assert
      expect(won).toEqual([true]);
    });
  },
);
