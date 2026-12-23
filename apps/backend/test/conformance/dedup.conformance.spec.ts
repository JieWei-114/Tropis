import Redis from 'ioredis';
import { RedisDedupAdapter } from '../../src/infrastructure/dedup/adapters/redis/redis-dedup.adapter';
import { describeDedupPort } from '../../src/infrastructure/dedup/__tests__/dedup.conformance';
import { defineKey } from '../../src/kernel/keyspace';
import { describeWithDocker } from '../support/docker';
import { startRedis, type StartedContainer } from '../support/containers';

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
          // Every command queued on the pipeline (eval, or a script the
          // adapter registered with defineCommand) goes to both copies.
          return () => {
            const first = target.pipeline() as unknown as Record<
              string,
              (...a: unknown[]) => unknown
            >;
            const second = target.pipeline() as unknown as Record<
              string,
              (...a: unknown[]) => unknown
            >;
            const both: unknown = new Proxy(
              {},
              {
                get(_t, command: string) {
                  if (command === 'exec') {
                    return async () => {
                      await first.exec();
                      return second.exec();
                    };
                  }
                  return (...args: unknown[]) => {
                    first[command](...args);
                    second[command](...args);
                    return both;
                  };
                },
              },
            );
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
