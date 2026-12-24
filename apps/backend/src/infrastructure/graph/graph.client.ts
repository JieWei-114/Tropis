import type { TenantId } from '../../kernel/keyspace';
import type { CapabilityHealth } from '../capability';
import {
  GRAPH_MAX_HOPS,
  type GraphAccessMode,
  type GraphChange,
  type GraphDriver,
  type GraphNodeRef,
  type GraphParams,
  type GraphPort,
  type GraphProperties,
  type GraphRecord,
  type GraphStep,
} from './graph.port';
import {
  assertLabel,
  assertNodeId,
  assertProperties,
  assertRelationshipType,
  assertResultTenant,
  assertTenant,
  assertTenantScopedQuery,
  bindTenant,
} from './graph.tenancy';

/**
 * GraphPort over any GraphDriver, and the only place that writes openCypher
 * (portable: no vendor procedures). Tenancy is enforced here:
 *
 *   - `$tenantId` is bound from the argument; a caller cannot pass it;
 *   - a query that does not reference it (outside comments and strings) is
 *     refused, and so is a result with another tenant's node or relationship.
 *
 * Neither proves that every pattern is constrained, so each query here has
 * `{tenantId: $tenantId}` on every node and relationship. read() and write()
 * are not on the port: they are for this class, its tests and one-off repairs.
 */
export class GraphClient implements GraphPort {
  constructor(private readonly driver: GraphDriver) {}

  read<T extends GraphRecord = GraphRecord>(
    tenantId: TenantId,
    cypher: string,
    params?: GraphParams,
  ): Promise<T[]> {
    return this.run<T>('read', tenantId, cypher, params);
  }

  write<T extends GraphRecord = GraphRecord>(
    tenantId: TenantId,
    cypher: string,
    params?: GraphParams,
  ): Promise<T[]> {
    return this.run<T>('write', tenantId, cypher, params);
  }

  async merge(tenantId: TenantId, change: GraphChange): Promise<boolean> {
    const guard = change.unlessRemoved;
    const params: GraphParams = {};
    const names = new Map<string, string>();
    const clauses: string[] = [];
    const key = ({ label, id }: GraphNodeRef) => `${label}\u0000${id}`;
    const mergeNode = (node: GraphNodeRef): string => {
      const known = names.get(key(node));
      if (known) return known;
      assertLabel(node.label);
      assertNodeId(node.id);
      const name = `n${names.size}`;
      names.set(key(node), name);
      params[`${name}_id`] = node.id;
      clauses.push(
        `MERGE (${name}:\`${node.label}\` {tenantId: $tenantId, id: $${name}_id})`,
      );
      return name;
    };
    // First, so that the node is locked before anything depends on the answer.
    if (guard) {
      const name = mergeNode(guard);
      clauses.push(
        `WITH ${name} WHERE coalesce(${name}.removed, false) = false`,
        `SET ${name}.removed = false`,
      );
    }
    for (const node of change.nodes) {
      const name = mergeNode(node);
      if (!node.props) continue;
      assertProperties(node.props);
      params[`${name}_props`] = node.props;
      clauses.push(`SET ${name} += $${name}_props`);
    }
    change.edges.forEach(({ from, type, to, props }, i) => {
      assertRelationshipType(type);
      const [a, b] = [names.get(key(from)), names.get(key(to))];
      if (!a || !b) {
        throw new Error(`Edge ${type} names a node that is not in the change`);
      }
      clauses.push(
        `MERGE (${a})-[r${i}:\`${type}\` {tenantId: $tenantId}]->(${b})`,
      );
      if (!props) return;
      assertProperties(props);
      params[`r${i}_props`] = props;
      clauses.push(`SET r${i} += $r${i}_props`);
    });
    if (!clauses.length) return true;
    const rows = await this.write<{ merged: number }>(
      tenantId,
      [...clauses, 'RETURN count(*) AS merged'].join('\n'),
      params,
    );
    return Number(rows[0]?.merged ?? 0) > 0;
  }

  async removeNode(
    tenantId: TenantId,
    { label, id }: GraphNodeRef,
    edgeTypes: readonly string[],
  ): Promise<void> {
    assertLabel(label);
    assertNodeId(id);
    edgeTypes.forEach(assertRelationshipType);
    await this.write(
      tenantId,
      `MERGE (n:\`${label}\` {tenantId: $tenantId, id: $id})
       SET n.removed = true
       WITH n
       OPTIONAL MATCH (n)-[r {tenantId: $tenantId}]-()
       WHERE type(r) IN $edgeTypes
       DELETE r`,
      { id, edgeTypes: [...edgeTypes] },
    );
  }

  async neighbors(
    tenantId: TenantId,
    node: GraphNodeRef,
    step: GraphStep & { label: string },
    page: { limit: number; offset?: number },
  ): Promise<string[]> {
    assertLabel(node.label);
    assertNodeId(node.id);
    assertLabel(step.label);
    assertRelationshipType(step.type);
    const [before, after] = arrow(step.direction);
    const rows = await this.read<{ id: string }>(
      tenantId,
      `MATCH (:\`${node.label}\` {tenantId: $tenantId, id: $id})${before}[:\`${step.type}\` {tenantId: $tenantId}]${after}(n:\`${step.label}\` {tenantId: $tenantId})
       RETURN DISTINCT n.id AS id
       ORDER BY id
       SKIP toInteger($offset) LIMIT toInteger($limit)`,
      { id: node.id, limit: page.limit, offset: page.offset ?? 0 },
    );
    return rows.map((r) => r.id);
  }

  async path(
    tenantId: TenantId,
    node: GraphNodeRef,
    { type, direction, maxHops }: GraphStep & { maxHops: number },
  ): Promise<string[]> {
    assertLabel(node.label);
    assertNodeId(node.id);
    assertRelationshipType(type);
    // Written into the query: a pattern's length cannot be a parameter.
    if (!Number.isInteger(maxHops) || maxHops < 1 || maxHops > GRAPH_MAX_HOPS) {
      throw new RangeError(`maxHops must be from 1 to ${GRAPH_MAX_HOPS}`);
    }
    const [before, after] = arrow(direction);
    const rows = await this.read<{ ids: string[] }>(
      tenantId,
      `MATCH p = (:\`${node.label}\` {tenantId: $tenantId, id: $id})${before}[:\`${type}\`*1..${maxHops}]${after}(:\`${node.label}\` {tenantId: $tenantId})
       WHERE all(r IN relationships(p) WHERE r.tenantId = $tenantId)
         AND all(n IN nodes(p) WHERE n.tenantId = $tenantId)
       RETURN [n IN nodes(p)[1..] | n.id] AS ids
       ORDER BY length(p) DESC
       LIMIT 1`,
      { id: node.id },
    );
    return rows[0]?.ids ?? [];
  }

  async mergeNode(
    tenantId: TenantId,
    label: string,
    id: string,
    props: GraphProperties = {},
  ): Promise<void> {
    assertLabel(label);
    assertNodeId(id);
    assertProperties(props);
    await this.write(
      tenantId,
      `MERGE (n:\`${label}\` {tenantId: $tenantId, id: $id}) SET n += $props`,
      { id, props },
    );
  }

  async mergeEdge(
    tenantId: TenantId,
    fromLabel: string,
    fromId: string,
    type: string,
    toLabel: string,
    toId: string,
    props: GraphProperties = {},
  ): Promise<boolean> {
    assertLabel(fromLabel);
    assertLabel(toLabel);
    assertRelationshipType(type);
    assertNodeId(fromId);
    assertNodeId(toId);
    assertProperties(props);
    const rows = await this.write<{ merged: number }>(
      tenantId,
      `MATCH (a:\`${fromLabel}\` {tenantId: $tenantId, id: $fromId})
       MATCH (b:\`${toLabel}\` {tenantId: $tenantId, id: $toId})
       MERGE (a)-[r:\`${type}\` {tenantId: $tenantId}]->(b)
       SET r += $props
       RETURN count(r) AS merged`,
      { fromId, toId, props },
    );
    return Number(rows[0]?.merged ?? 0) > 0;
  }

  async ensureUniqueNodes(labels: readonly string[]): Promise<void> {
    for (const label of labels) {
      assertLabel(label);
      // A composite property uniqueness constraint, which Neo4j Community
      // has; a node key would also require the properties to exist, but that
      // is Enterprise only.
      await this.driver.run(
        'write',
        `CREATE CONSTRAINT \`${label}_tenant_id\` IF NOT EXISTS
         FOR (n:\`${label}\`) REQUIRE (n.tenantId, n.id) IS UNIQUE`,
        {},
      );
    }
  }

  health(): Promise<CapabilityHealth> {
    return this.driver.health();
  }

  /** Closes the engine's connections on shutdown. */
  async onApplicationShutdown(): Promise<void> {
    await this.driver.close();
  }

  private async run<T extends GraphRecord>(
    mode: GraphAccessMode,
    tenantId: TenantId,
    cypher: string,
    params?: GraphParams,
  ): Promise<T[]> {
    assertTenant(tenantId);
    assertTenantScopedQuery(cypher);
    const records = await this.driver.run(
      mode,
      cypher,
      bindTenant(tenantId, params),
    );
    assertResultTenant(tenantId, records);
    return records as T[];
  }
}

/** What stands before and after a relationship pattern, seen from the node. */
const arrow = (direction: GraphStep['direction']): [string, string] =>
  direction === 'out' ? ['-', '->'] : ['<-', '-'];
