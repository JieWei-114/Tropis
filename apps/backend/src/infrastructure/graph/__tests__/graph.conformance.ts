import { toTenantId, type TenantId } from '../../../kernel/keyspace';
import {
  uniqueId,
  type ConformanceTarget,
} from '../../capability/__tests__/conformance-helpers';
import type { GraphClient } from '../graph.client';
import { GRAPH_MAX_HOPS, type GraphNode } from '../graph.port';
import { GraphTenancyError } from '../graph.tenancy';

/**
 * Behaviour GraphPort must have over every driver. It also reads through
 * GraphClient's own queries, to see what the operations really wrote.
 */
export function describeGraphPort(
  adapter: string,
  target: ConformanceTarget<GraphClient> & {
    /** Makes (tenantId, id) unique for a label, as a migration does. */
    unique: (label: string) => Promise<void>;
  },
): void {
  describe(`GraphPort conformance: ${adapter}`, () => {
    let graph: GraphClient;
    const run = uniqueId().slice(0, 8);
    const tenantA: TenantId = toTenantId(`graph-a-${run}`);
    const tenantB: TenantId = toTenantId(`graph-b-${run}`);

    const countPeople = async (tenantId: TenantId, id?: string) => {
      const rows = await graph.read<{ total: number }>(
        tenantId,
        `MATCH (p:Person {tenantId: $tenantId})
         WHERE $id IS NULL OR p.id = $id
         RETURN count(p) AS total`,
        { id: id ?? null },
      );
      return rows[0].total;
    };

    beforeAll(async () => {
      graph = await target.make();
    });

    afterAll(async () => {
      for (const tenantId of [tenantA, tenantB]) {
        await graph
          .write(tenantId, 'MATCH (n {tenantId: $tenantId}) DETACH DELETE n')
          .catch(() => undefined);
      }
      await target.teardown?.(graph);
    });

    it('reports up', async () => {
      expect((await graph.health()).status).toBe('up');
    });

    it('merges nodes idempotently and stamps the tenant', async () => {
      await graph.mergeNode(tenantA, 'Person', 'p1', { name: 'Ada' });
      await graph.mergeNode(tenantA, 'Person', 'p1', { role: 'admin' });
      expect(await countPeople(tenantA, 'p1')).toBe(1);

      const rows = await graph.read<{ p: GraphNode }>(
        tenantA,
        'MATCH (p:Person {tenantId: $tenantId, id: $id}) RETURN p',
        { id: 'p1' },
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].p.labels).toEqual(['Person']);
      expect(rows[0].p.properties).toEqual({
        tenantId: tenantA,
        id: 'p1',
        name: 'Ada',
        role: 'admin',
      });
    });

    it('does not let one tenant read another tenant’s nodes', async () => {
      await graph.mergeNode(tenantA, 'Person', 'only-a');
      expect(await countPeople(tenantB, 'only-a')).toBe(0);
      const rows = await graph.read(
        tenantB,
        'MATCH (p:Person {tenantId: $tenantId}) RETURN p.id AS id',
      );
      expect(rows.map((r) => r.id)).not.toContain('only-a');
    });

    it('refuses a query whose result reaches into another tenant', async () => {
      await graph.mergeNode(tenantA, 'Person', 'leak-a');
      await graph.mergeNode(tenantB, 'Person', 'leak-b');
      await expect(
        graph.read(
          tenantA,
          'MATCH (p:Person) WHERE $tenantId IS NOT NULL RETURN p',
        ),
      ).rejects.toThrow(/outside the tenant/);
    });

    // Reproduces the gap: without the constraint, concurrent MERGEs of one
    // key both missed and each created the node.
    it('keeps one node per key under concurrent merges once the key is unique', async () => {
      await target.unique('Person');
      await Promise.all(
        Array.from({ length: 8 }, () =>
          graph.mergeNode(tenantA, 'Person', 'racer'),
        ),
      );
      expect(await countPeople(tenantA, 'racer')).toBe(1);
    });

    it('keeps equal ids in different tenants as separate nodes', async () => {
      await graph.mergeNode(tenantA, 'Person', 'shared', { name: 'in-a' });
      await graph.mergeNode(tenantB, 'Person', 'shared', { name: 'in-b' });
      const [a] = await graph.read<{ name: string }>(
        tenantA,
        'MATCH (p:Person {tenantId: $tenantId, id: "shared"}) RETURN p.name AS name',
      );
      const [b] = await graph.read<{ name: string }>(
        tenantB,
        'MATCH (p:Person {tenantId: $tenantId, id: "shared"}) RETURN p.name AS name',
      );
      expect(a.name).toBe('in-a');
      expect(b.name).toBe('in-b');
    });

    it('merges edges inside a tenant and refuses edges across tenants', async () => {
      await graph.mergeNode(tenantA, 'Person', 'alice');
      await graph.mergeNode(tenantA, 'Team', 'core');
      await graph.mergeNode(tenantB, 'Team', 'rival');

      expect(
        await graph.mergeEdge(
          tenantA,
          'Person',
          'alice',
          'MEMBER_OF',
          'Team',
          'core',
          {
            since: 2024,
          },
        ),
      ).toBe(true);
      expect(
        await graph.mergeEdge(
          tenantA,
          'Person',
          'alice',
          'MEMBER_OF',
          'Team',
          'core',
        ),
      ).toBe(true);
      expect(
        await graph.mergeEdge(
          tenantA,
          'Person',
          'alice',
          'MEMBER_OF',
          'Team',
          'rival',
        ),
      ).toBe(false);
      expect(
        await graph.mergeEdge(
          tenantB,
          'Person',
          'alice',
          'MEMBER_OF',
          'Team',
          'rival',
        ),
      ).toBe(false);

      const edges = await graph.read<{
        team: string;
        since: number;
        tenant: string;
      }>(
        tenantA,
        `MATCH (:Person {tenantId: $tenantId, id: 'alice'})
               -[r:MEMBER_OF {tenantId: $tenantId}]->(t:Team {tenantId: $tenantId})
         RETURN t.id AS team, r.since AS since, r.tenantId AS tenant`,
      );
      expect(edges).toEqual([{ team: 'core', since: 2024, tenant: tenantA }]);

      const fromB = await graph.read(
        tenantB,
        `MATCH (p:Person {tenantId: $tenantId})-[:MEMBER_OF]->(t)
         RETURN t.id AS team`,
      );
      expect(fromB).toEqual([]);
    });

    it('merges a whole change or nothing, and holds back a removed node', async () => {
      // Arrange
      const person = { label: 'Person', id: 'joiner' };
      const team = { label: 'Team', id: 'joined' };
      const change = {
        unlessRemoved: person,
        nodes: [person, { ...team, props: { size: 1 } }],
        edges: [
          { from: person, type: 'MEMBER_OF', to: team, props: { since: 1 } },
        ],
      };
      const members = (tenant: TenantId) =>
        graph.neighbors(
          tenant,
          team,
          { type: 'MEMBER_OF', direction: 'in', label: 'Person' },
          { limit: 10 },
        );

      // Act, Assert: repeating it changes nothing
      expect(await graph.merge(tenantA, change)).toBe(true);
      expect(await graph.merge(tenantA, change)).toBe(true);
      expect(await members(tenantA)).toEqual(['joiner']);
      expect(await members(tenantB)).toEqual([]);

      // Act, Assert: a removed node stays removed, in its tenant only
      await graph.removeNode(tenantA, person, ['MEMBER_OF']);
      expect(await members(tenantA)).toEqual([]);
      expect(await graph.merge(tenantA, change)).toBe(false);
      expect(await members(tenantA)).toEqual([]);
      expect(await graph.merge(tenantB, change)).toBe(true);
    });

    it('refuses an edge to a node that is not in the change', async () => {
      const node = { label: 'Person', id: 'half' };
      const nobody = { label: 'Person', id: 'nobody' };
      await expect(
        graph.merge(tenantA, {
          nodes: [node],
          edges: [{ from: node, type: 'KNOWS', to: nobody }],
        }),
      ).rejects.toThrow(/not in the change/);
      expect(await countPeople(tenantA, 'half')).toBe(0);
    });

    it('pages neighbors by id, following the relationship the way asked', async () => {
      const boss = { label: 'Person', id: 'boss' };
      for (const id of ['r3', 'r1', 'r2']) {
        const report = { label: 'Person', id };
        await graph.merge(tenantA, {
          nodes: [boss, report],
          edges: [{ from: report, type: 'REPORTS_TO', to: boss }],
        });
      }
      const near = (direction: 'in' | 'out') =>
        graph.neighbors(
          tenantA,
          boss,
          { type: 'REPORTS_TO', label: 'Person', direction },
          { limit: 2, offset: direction === 'in' ? 1 : 0 },
        );
      expect(await near('in')).toEqual(['r2', 'r3']);
      expect(await near('out')).toEqual([]);
    });

    it('walks a path either way, nearest first, through a removed node', async () => {
      const at = (i: number) => ({ label: 'Person', id: `hop-${i}` });
      for (const i of [0, 1, 2]) {
        await graph.merge(tenantA, {
          nodes: [at(i), at(i + 1)],
          edges: [{ from: at(i), type: 'FOLLOWED_BY', to: at(i + 1) }],
        });
      }
      await graph.removeNode(tenantA, at(1), ['MEMBER_OF']);
      const walk = (from: number, direction: 'in' | 'out', maxHops = 10) =>
        graph.path(tenantA, at(from), {
          type: 'FOLLOWED_BY',
          direction,
          maxHops,
        });

      expect(await walk(3, 'in')).toEqual(['hop-2', 'hop-1', 'hop-0']);
      expect(await walk(0, 'out', 2)).toEqual(['hop-1', 'hop-2']);
      expect(await walk(0, 'in')).toEqual([]);
      await expect(walk(0, 'out', GRAPH_MAX_HOPS + 1)).rejects.toThrow(
        RangeError,
      );
    });

    it('runs hand-written writes with $tenantId bound', async () => {
      await graph.write(
        tenantA,
        'CREATE (:Tag {tenantId: $tenantId, id: $id, name: $name})',
        { id: `tag-${run}`, name: 'graph' },
      );
      const rows = await graph.read(
        tenantA,
        'MATCH (t:Tag {tenantId: $tenantId}) RETURN t.name AS name',
      );
      expect(rows).toEqual([{ name: 'graph' }]);
    });

    it('rejects queries and inputs that bypass tenancy', async () => {
      await expect(graph.read(tenantA, 'MATCH (n) RETURN n')).rejects.toThrow(
        GraphTenancyError,
      );
      await expect(
        graph.read(tenantA, 'MATCH (n) RETURN n // $tenantId'),
      ).rejects.toThrow(GraphTenancyError);
      await expect(
        graph.read(tenantA, "MATCH (n) WHERE n.x = '$tenantId' RETURN n"),
      ).rejects.toThrow(GraphTenancyError);
      await expect(
        graph.read(tenantA, 'MATCH (n {tenantId: $tenantId}) RETURN n', {
          tenantId: tenantB,
        }),
      ).rejects.toThrow(GraphTenancyError);
      await expect(
        graph.mergeNode(tenantA, 'Person', 'x', { tenantId: tenantB } as never),
      ).rejects.toThrow(GraphTenancyError);
      await expect(
        graph.mergeNode(tenantA, 'Person) DETACH DELETE (x', 'x'),
      ).rejects.toThrow(GraphTenancyError);
      await expect(
        graph.mergeEdge(tenantA, 'Person', 'a', 'bad-type', 'Team', 'b'),
      ).rejects.toThrow(GraphTenancyError);
      expect(await countPeople(tenantA, 'x')).toBe(0);
    });
  });
}
