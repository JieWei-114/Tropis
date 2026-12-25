import { toTenantId, type TenantId } from '../../../kernel/keyspace';
import {
  sleep,
  uniqueId,
} from '../../capability/__tests__/conformance-helpers';
import type {
  FeedMessage,
  PresencePort,
  RealtimeFeed,
  RealtimePayload,
  RealtimePort,
  UserPresenceState,
} from '../realtime.port';
import { roomsOf } from '../realtime.rooms';

export interface RealtimeCluster {
  /** Publisher in a process that holds no clients (e.g. a worker). */
  publisher: RealtimePort;
  /** Processes holding clients. */
  nodes: RealtimeFeed[];
  /** Cuts every process's subscription, as a Redis failover does. */
  interrupt?(): Promise<void>;
  /** Makes the feed forget its past, as an eviction does. */
  forget?(tenantId: TenantId): Promise<void>;
  teardown(): Promise<void>;
}

async function eventually(check: () => boolean, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await sleep(20);
  }
}

const note = (message: string): RealtimePayload => ({
  case: 'notification',
  value: { message },
});

type Received = { id: string } & Record<string, unknown>;
const parse = (m: FeedMessage) => JSON.parse(m.data) as Received;
const text = (r: Received) =>
  'resync' in r
    ? 'resync'
    : (r.notification as { message?: string } | undefined)?.message;

/** Behaviour every RealtimePort + RealtimeFeed adapter must share. */
export function describeRealtimePort(
  adapter: string,
  make: () => Promise<RealtimeCluster>,
): void {
  describe(`Realtime feed conformance: ${adapter}`, () => {
    let cluster: RealtimeCluster;
    let tenantA: TenantId;
    let tenantB: TenantId;

    beforeAll(async () => {
      cluster = await make();
    });
    afterAll(() => cluster?.teardown());
    beforeEach(() => {
      const run = uniqueId().slice(0, 8);
      tenantA = toTenantId(`rt-a-${run}`);
      tenantB = toTenantId(`rt-b-${run}`);
    });

    /** A client of `node` (the first unless told) and what it received. */
    const connect = async (
      tenantId: TenantId,
      userId: string,
      options: { roles?: string[]; node?: number; after?: string } = {},
    ) => {
      const { roles = [], node = 0, after } = options;
      const seen: Received[] = [];
      const subscription = await cluster.nodes
        .at(node)!
        .subscribe(
          tenantId,
          { rooms: roomsOf({ tenantId, userId, roles }), after },
          (m) => {
            expect(parse(m).id).toBe(m.id);
            seen.push(parse(m));
          },
        );
      return { seen, subscription, texts: () => seen.map(text) };
    };

    it('reports up', async () => {
      expect((await cluster.publisher.health()).status).toBe('up');
    });

    it('delivers a tenant publish to that tenant on every node and never to another', async () => {
      const a1 = await connect(tenantA, 'u1');
      const a2 = await connect(tenantA, 'u2', { node: -1 });
      const b = await connect(tenantB, 'u1');

      await cluster.publisher.publishToTenant(tenantA, {
        case: 'trackingBatch',
        value: { eventCount: 3 },
      });

      await eventually(() => a1.seen.length > 0 && a2.seen.length > 0);
      await sleep(200);
      expect(a1.seen).toEqual([
        {
          id: expect.any(String) as string,
          createTime: expect.any(String) as string,
          trackingBatch: { eventCount: 3 },
        },
      ]);
      expect(a2.seen).toEqual(a1.seen);
      expect(b.seen).toEqual([]);
    });

    it('delivers a user publish only to that user of that tenant', async () => {
      const target = await connect(tenantA, 'me', { node: -1 });
      const sameTenant = await connect(tenantA, 'other');
      const sameIdOtherTenant = await connect(tenantB, 'me');

      await cluster.publisher.publishToUser(tenantA, 'me', note('hi'));

      await eventually(() => target.seen.length > 0);
      await sleep(200);
      expect(target.texts()).toEqual(['hi']);
      expect(sameTenant.seen).toEqual([]);
      expect(sameIdOtherTenant.seen).toEqual([]);
    });

    it('delivers a role publish once to each holder, and follows a role change', async () => {
      const admin = await connect(tenantA, 'boss', {
        roles: ['admin', 'editor'],
        node: -1,
      });
      const member = await connect(tenantA, 'joe', { roles: ['member'] });

      const roles = ['admin', 'editor'];
      await cluster.publisher.publishToRoles(tenantA, roles, note('1'));
      await eventually(() => admin.seen.length > 0);
      admin.subscription.setRooms(
        roomsOf({ tenantId: tenantA, userId: 'boss', roles: ['member'] }),
      );
      await cluster.publisher.publishToRoles(tenantA, roles, note('2'));
      await cluster.publisher.publishToTenant(tenantA, note('3'));

      // Two processes: one having it says nothing about the other.
      await eventually(() => admin.seen.length > 1 && member.seen.length > 0);
      expect(admin.texts()).toEqual(['1', '3']);
      expect(member.texts()).toEqual(['3']);
    });

    it('gives a client that comes back what it missed, for its rooms, in order', async () => {
      const before = await connect(tenantA, 'u1');
      await cluster.publisher.publishToTenant(tenantA, note('seen'));
      await eventually(() => before.seen.length === 1);
      before.subscription.close();

      await cluster.publisher.publishToUser(tenantA, 'u1', note('missed 1'));
      await cluster.publisher.publishToUser(tenantA, 'u2', note('not mine'));
      await cluster.publisher.publishToTenant(tenantA, note('missed 2'));
      const back = await connect(tenantA, 'u1', {
        node: -1,
        after: before.seen[0].id,
      });

      expect(back.texts()).toEqual(['missed 1', 'missed 2']);
      expect(before.texts()).toEqual(['seen']);
    });

    it('resumes a quiet feed from its position without a resync', async () => {
      const before = await connect(tenantA, 'u1');
      before.subscription.close();
      await cluster.publisher.publishToTenant(tenantA, note('first ever'));
      const { position } = before.subscription;
      const back = await connect(tenantA, 'u1', { after: position });
      expect(back.texts()).toEqual(['first ever']);
    });

    it.each([['1-0'], ['not a position'], ['1'.repeat(40) + '-0']])(
      'answers a position it no longer covers (%s) with a resync',
      async (after) => {
        await cluster.publisher.publishToTenant(tenantA, note('old'));
        const back = await connect(tenantA, 'u1', { after });
        expect(back.texts()).toEqual(['resync']);

        await cluster.publisher.publishToTenant(tenantA, note('new'));
        await eventually(() => back.seen.length > 1);
        expect(back.texts()).toEqual(['resync', 'new']);
      },
    );

    it('loses and repeats nothing when clients come back in the middle of a burst', async () => {
      const first = await connect(tenantA, 'u1');
      const { position } = first.subscription;
      const sent = Array.from({ length: 200 }, (_, i) => String(i));
      const publishing = Promise.all(
        sent.map(async (m) => {
          await sleep(Number(m) / 4);
          await cluster.publisher.publishToTenant(tenantA, note(m));
        }),
      );
      const late: Awaited<ReturnType<typeof connect>>[] = [];
      for (let i = 0; i < 10; i++) {
        late.push(
          await connect(tenantA, 'u1', { node: i % 2, after: position }),
        );
        await sleep(3);
      }
      await publishing;
      await eventually(() => first.seen.length === sent.length);
      await eventually(() => late.every((c) => c.seen.length >= sent.length));
      expect([...first.texts()].sort()).toEqual([...sent].sort());
      for (const client of late) expect(client.seen).toEqual(first.seen);
    });

    it('fills the gap of a lost subscription for clients that stayed', async () => {
      if (!cluster.interrupt) return;
      const client = await connect(tenantA, 'u1');
      await cluster.interrupt();
      await cluster.publisher.publishToTenant(tenantA, note('during'));
      await eventually(() => client.seen.length > 0);
      await cluster.publisher.publishToTenant(tenantA, note('after'));
      await eventually(() => client.seen.length > 1);
      expect(client.texts()).toEqual(['during', 'after']);
    });

    it('tells every process to end a tenant, also after an outage', async () => {
      const heard: TenantId[][] = [];
      for (const node of cluster.nodes) {
        const tenants: TenantId[] = [];
        heard.push(tenants);
        await node.onDisconnect((tenantId) => tenants.push(tenantId));
      }
      await cluster.publisher.disconnectTenant(tenantA);
      await eventually(() => heard.every((h) => h.includes(tenantA)));

      if (!cluster.interrupt) return;
      await cluster.interrupt();
      // Not kept: said again until the subscriptions are back.
      const deadline = Date.now() + 5_000;
      while (!heard.every((h) => h.includes(tenantB))) {
        if (Date.now() > deadline) throw new Error('not every process heard');
        await cluster.publisher.disconnectTenant(tenantB);
        await sleep(100);
      }
    });

    it('tells clients to resync when the past was evicted', async () => {
      if (!cluster.forget) return;
      const { subscription } = await connect(tenantA, 'u1');
      await cluster.forget(tenantA);
      const back = await connect(tenantA, 'u1', {
        after: subscription.position,
      });
      expect(back.texts()).toEqual(['resync']);
    });
  });
}

export interface PresenceCluster {
  /** One presence port per process. */
  nodes: PresencePort[];
  teardown(): Promise<void>;
}

/** Behaviour every PresencePort adapter must share. */
export function describePresencePort(
  adapter: string,
  make: () => Promise<PresenceCluster>,
): void {
  describe(`Presence conformance: ${adapter}`, () => {
    let cluster: PresenceCluster;
    let tenant: TenantId;
    let heard: UserPresenceState[];

    beforeAll(async () => {
      cluster = await make();
      await cluster.nodes[0].onChange((tenantId, change) => {
        if (tenantId === tenant) heard.push(change);
      });
    });
    afterAll(() => cluster?.teardown());
    beforeEach(() => {
      heard = [];
      tenant = toTenantId(`pr-${uniqueId().slice(0, 8)}`);
    });

    it('reads a user over all their connections and announces only changes of that', async () => {
      const [here] = cluster.nodes;
      const there = cluster.nodes.at(-1)!;
      await here.set(tenant, 'ada', 'tab-1', 'active');
      await there.set(tenant, 'ada', 'tab-2', 'away');
      await here.set(tenant, 'ada', 'tab-1', 'active');
      await here.set(tenant, 'bob', 'tab-3', 'away');
      expect(await there.list(tenant)).toEqual([
        { userId: 'ada', state: 'active' },
        { userId: 'bob', state: 'away' },
      ]);

      await here.clear(tenant, 'ada', 'tab-1');
      expect(await here.list(tenant)).toEqual(
        expect.arrayContaining([{ userId: 'ada', state: 'away' }]),
      );
      await there.clear(tenant, 'ada', 'tab-2');
      expect(await here.list(tenant)).toEqual([
        { userId: 'bob', state: 'away' },
      ]);

      await eventually(() => heard.length >= 4);
      expect(heard).toEqual([
        { userId: 'ada', state: 'active' },
        { userId: 'bob', state: 'away' },
        { userId: 'ada', state: 'away' },
        { userId: 'ada', state: 'offline' },
      ]);
    });

    it('keeps tenants apart', async () => {
      const other = toTenantId(`pr-${uniqueId().slice(0, 8)}`);
      await cluster.nodes[0].set(other, 'ada', 'tab-1', 'active');
      expect(await cluster.nodes[0].list(tenant)).toEqual([]);
      await sleep(100);
      expect(heard).toEqual([]);
    });
  });
}
