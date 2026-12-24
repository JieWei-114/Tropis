import Redis from 'ioredis';
import { RedisPresenceAdapter } from '../../src/infrastructure/realtime/adapters/redis/redis-presence.adapter';
import { RedisRealtimeAdapter } from '../../src/infrastructure/realtime/adapters/redis/redis-realtime.adapter';
import {
  describePresencePort,
  describeRealtimePort,
} from '../../src/infrastructure/realtime/__tests__/realtime.conformance';
import {
  realtimeKeys,
  tenantRoom,
} from '../../src/infrastructure/realtime/realtime.rooms';
import { toTenantId } from '../../src/kernel/keyspace';
import { describeWithDocker } from '../support/docker';
import {
  startRedis,
  waitUntil,
  type StartedContainer,
} from '../support/containers';

jest.setTimeout(240_000);

describeWithDocker('Realtime conformance (redis)')(
  'Realtime conformance (redis)',
  () => {
    const keys = realtimeKeys({ app: 'tropis', env: 'conformance' });
    let container: StartedContainer;
    let clients: Redis[] = [];
    const connect = () => {
      const client = new Redis({
        host: container.host,
        port: container.port(6379),
      });
      clients.push(client);
      return client;
    };

    beforeAll(async () => {
      container = await startRedis();
    });
    afterAll(async () => {
      clients.forEach((c) => c.disconnect());
      clients = [];
      await container?.stop();
    });

    describeRealtimePort('redis', () => {
      const [a, b, worker] = [connect(), connect(), connect()];
      const nodes = [a, b].map(
        (redis) => new RedisRealtimeAdapter(redis, keys),
      );
      const publisher = new RedisRealtimeAdapter(worker, keys);
      return Promise.resolve({
        publisher,
        nodes,
        interrupt: async () => {
          await worker.client('KILL', 'TYPE', 'pubsub');
        },
        forget: async (tenantId) => {
          await worker.del(keys.feed(tenantId));
        },
        teardown: async () => {
          await Promise.all([...nodes, publisher].map((n) => n.close()));
        },
      });
    });

    it('listens to a tenant only while it holds one of its clients', async () => {
      // Arrange
      const redis = connect();
      const node = new RedisRealtimeAdapter(redis, keys);
      const [mine, other] = ['rt-mine', 'rt-other'].map((t) => toTenantId(t));
      const listening = async () =>
        ((await redis.call('PUBSUB', 'SHARDCHANNELS')) as string[]).filter(
          (c) => [keys.feed(mine), keys.feed(other)].includes(c),
        );
      const heard: string[] = [];
      const join = () =>
        node.subscribe(mine, { rooms: [tenantRoom(mine)] }, (m) =>
          heard.push(m.data),
        );

      // Act: two clients of one tenant, then both leave and one comes back.
      const [first, second] = await Promise.all([join(), join()]);
      expect(await listening()).toEqual([keys.feed(mine)]);
      first.close();
      first.close(); // closing twice must not count twice
      expect(await listening()).toEqual([keys.feed(mine)]);
      second.close();
      const back = await join();

      // Assert: still subscribed, in the order the calls were made.
      await node.publishToTenant(mine, {
        case: 'notification',
        value: { message: 'hello again' },
      });
      await waitUntil(
        'the event',
        () => Promise.resolve(heard.length === 1),
        5_000,
      );
      back.close();
      await waitUntil(
        'the unsubscribe',
        async () => (await listening()).length === 0,
        5_000,
      );
      await node.close();
    });

    describePresencePort('redis', () => {
      const nodes = [connect(), connect()].map(
        (redis) => new RedisPresenceAdapter(redis, keys),
      );
      return Promise.resolve({
        nodes,
        teardown: async () => {
          await Promise.all(nodes.map((n) => n.close()));
        },
      });
    });

    it('stops counting a connection its process no longer refreshes', async () => {
      // Arrange: a process died 90 s ago; its connection was never cleared.
      const redis = connect();
      const presence = new RedisPresenceAdapter(redis, keys);
      const tenant = toTenantId('pr-crashed');
      await redis.hset(keys.connections(tenant, 'ada'), 'dead', 'active|1');
      await redis.zadd(keys.active(tenant), 1, 'ada');
      const heard: unknown[] = [];
      await presence.onChange((_t, change) => heard.push(change));

      // Act + Assert
      expect(await presence.list(tenant)).toEqual([]);
      await presence.set(tenant, 'ada', 'new', 'away');
      expect(await presence.list(tenant)).toEqual([
        { userId: 'ada', state: 'away' },
      ]);
      expect(await redis.hkeys(keys.connections(tenant, 'ada'))).toEqual([
        'new',
      ]);
      await presence.close();
    });
  },
);
