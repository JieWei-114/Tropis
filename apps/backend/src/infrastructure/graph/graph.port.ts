import type { TenantId } from '../../kernel/keyspace';
import type { HealthCheckable } from '../capability';

/**
 * Graph — nodes, relationships and walks along them. The port has typed
 * operations only; the query language stays in GraphClient, behind a
 * GraphDriver, so another openCypher store (Memgraph, FalkorDB, Apache AGE) is
 * a driver and no caller changes.
 *
 * Every node and relationship carries its tenant and node identity is
 * (tenantId, id), so an operation reaches the tenant it is given and no other.
 */
export const GRAPH = Symbol('GRAPH');

export type GraphParams = Record<string, unknown>;
export type GraphRecord = Record<string, unknown>;
export type GraphProperties = Record<
  string,
  string | number | boolean | null | string[] | number[] | boolean[]
>;

/** Driver-neutral shape of a node returned by a query. */
export interface GraphNode {
  labels: string[];
  properties: Record<string, unknown>;
}

/** Driver-neutral shape of a relationship returned by a query. */
export interface GraphRelationship {
  type: string;
  properties: Record<string, unknown>;
}

/** A node by what identifies it inside its tenant. */
export interface GraphNodeRef {
  label: string;
  id: string;
}

/** Nodes and the relationships between them, written together. */
export interface GraphChange {
  /**
   * Write nothing when this node was removed (removeNode). It is created with
   * the rest when it does not exist yet.
   */
  unlessRemoved?: GraphNodeRef;
  nodes: readonly (GraphNodeRef & { props?: GraphProperties })[];
  /** `from` and `to` are nodes of this change. */
  edges: readonly {
    from: GraphNodeRef;
    type: string;
    to: GraphNodeRef;
    props?: GraphProperties;
  }[];
}

/** Which relationships of a node to follow: those it is the end of, or the start of. */
export interface GraphStep {
  type: string;
  direction: 'in' | 'out';
}

/** The most relationships path() follows: each hop can multiply the work. */
export const GRAPH_MAX_HOPS = 20;

export interface GraphPort extends HealthCheckable {
  /** Upserts node (label, tenantId, id) and merges `props` into it. */
  mergeNode(
    tenantId: TenantId,
    label: string,
    id: string,
    props?: GraphProperties,
  ): Promise<void>;
  /**
   * Upserts a relationship between two nodes of the same tenant. Resolves
   * false (and writes nothing) when either endpoint does not exist in that
   * tenant.
   */
  mergeEdge(
    tenantId: TenantId,
    fromLabel: string,
    fromId: string,
    type: string,
    toLabel: string,
    toId: string,
    props?: GraphProperties,
  ): Promise<boolean>;
  /**
   * Upserts all of `change` or none of it, in one transaction. Resolves false
   * when `unlessRemoved` held it back.
   */
  merge(tenantId: TenantId, change: GraphChange): Promise<boolean>;
  /**
   * Marks a node removed for good and drops its relationships of
   * `edgeTypes`, either way; others stay, so a walk through it still works. A
   * node never seen is created removed: a change for it that arrives late is
   * still held back by `unlessRemoved`.
   */
  removeNode(
    tenantId: TenantId,
    node: GraphNodeRef,
    edgeTypes: readonly string[],
  ): Promise<void>;
  /** Ids of the `label` nodes one step away, ordered by id. */
  neighbors(
    tenantId: TenantId,
    node: GraphNodeRef,
    step: GraphStep & { label: string },
    page: { limit: number; offset?: number },
  ): Promise<string[]>;
  /**
   * Ids along the longest walk from `node` over nodes of its own label, at
   * most `maxHops` steps (1 to GRAPH_MAX_HOPS); nearest first, without `node`.
   */
  path(
    tenantId: TenantId,
    node: GraphNodeRef,
    step: GraphStep & { maxHops: number },
  ): Promise<string[]>;
  /**
   * Makes (tenantId, id) unique per label, idempotently. Without it a MERGE
   * scans every node of the label, and two concurrent MERGEs of the same key
   * both miss and create a duplicate; the constraint gives MERGE an index and
   * a lock. Schema, not data, so it takes no tenant. Fails when the label
   * already holds duplicates: they have to be cleaned up first.
   */
  ensureUniqueNodes(labels: readonly string[]): Promise<void>;
}

export type GraphAccessMode = 'read' | 'write';

/**
 * Adapter-facing contract: execute Cypher in a read or write session and
 * return driver-neutral records. Tenancy checks live once in GraphClient.
 */
export interface GraphDriver extends HealthCheckable {
  run(
    mode: GraphAccessMode,
    cypher: string,
    params: GraphParams,
  ): Promise<GraphRecord[]>;
  close(): Promise<void>;
}

export const GRAPH_ADAPTERS = ['neo4j', 'disabled'] as const;
export type GraphAdapterName = (typeof GRAPH_ADAPTERS)[number];
