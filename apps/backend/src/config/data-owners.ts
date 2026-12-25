/**
 * Who owns each piece of stored data. A unit reads and writes only what it
 * owns here; another unit that needs it asks the owner (its public service,
 * an RPC or an event), so a schema or a key layout can change with one
 * unit's review. The checks that hold it:
 *
 * - `src/config/__tests__/data-owners.spec.ts` (CI): every Mongo schema,
 *   Redis key, ClickHouse and Postgres table, vector collection, search index
 *   and graph label in the code is listed here, under the unit whose folder
 *   declares it, and nothing listed here is gone from the code.
 * - The Mongo boot check (infrastructure/documents/adapters/mongoose/collection-owners.ts):
 *   every model the connection compiled writes a listed collection, one
 *   model per collection, so a model built at run time from a string name
 *   cannot open another unit's collection.
 * - ESLint: the raw Mongo connection (`InjectConnection`, `mongoose`'s
 *   default export) is for infrastructure/documents only.
 * - dependency-cruiser `no-cross-unit-repositories-or-schemas`: a unit never
 *   imports another's schema or repository.
 *
 * A unit is the folder under its layer: `foundation/user`,
 * `infrastructure/outbox`. Job queues are not listed: a queue name declared
 * by two modules already fails at boot (infrastructure/jobs/jobs.registry.ts).
 */
export interface DataOwnership {
  /** MongoDB collections. */
  mongo?: readonly string[];
  /** Keyspace modules (`defineKey({ module })`): every Redis key they build. */
  keys?: readonly string[];
  /** ClickHouse tables, `database.table`. */
  olap?: readonly string[];
  /** Postgres tables. */
  sql?: readonly string[];
  /** Vector store collections, declared as `*_VECTOR_COLLECTION` constants. */
  vector?: readonly string[];
  /** Search indexes, declared as `*_SEARCH_INDEX` constants. */
  search?: readonly string[];
  /** Graph node labels and relationship types. */
  graph?: readonly string[];
}

export type DataStore = keyof DataOwnership;

export const DATA_OWNERS = {
  'foundation/api-keys': { mongo: ['api_keys'] },
  'foundation/auth': { keys: ['auth'] },
  'foundation/identity': { mongo: ['credentials'] },
  'foundation/notification': { mongo: ['notification_ledger'] },
  'foundation/tenant': { mongo: ['tenants'], keys: ['tenant'] },
  'foundation/user': {
    mongo: ['users', 'user_lookup_keys'],
    keys: ['user'],
  },
  // Read models of the user store, rebuilt from it.
  'foundation/user-directory': {
    vector: ['user-profile'],
    search: ['users'],
  },
  'features/analytics': {
    mongo: ['eventlogs'],
    keys: ['analytics'],
    olap: ['logs.analytics_events_v2', 'logs.analytics_minutely_v2_agg'],
  },
  'features/membership-graph': {
    keys: ['membership-graph'],
    graph: ['User', 'Tenant', 'MEMBER_OF', 'INVITED'],
  },
  'features/metrics-export': { mongo: ['metrics_exports'] },
  'features/points': {
    mongo: ['points_events', 'points_snapshots', 'points_keys'],
  },
  'features/tracking': {
    keys: ['tracking'],
    olap: ['logs.user_behavior_v2'],
  },
  'common/audit': { keys: ['audit'], olap: ['logs.audit_log_v2'] },
  'infrastructure/migrations': { olap: ['logs.schema_migrations'] },
  'infrastructure/outbox': {
    mongo: ['outbox', 'outbox_heads', 'outbox_leases'],
  },
  // One table for every vector collection, each row scoped by (tenant,
  // collection); the collections themselves belong to their units above.
  'infrastructure/vector': { sql: ['vector_embeddings'] },
  'transport/http': { keys: ['http', 'signature'] },
  'transport/pipeline': { keys: ['edge'] },
  'transport/realtime': { keys: ['realtime'] },
  'transport/rpc': { keys: ['rpc'] },
} as const satisfies Record<string, DataOwnership>;

/** The unit that owns `name` in `store`, if any. */
export function ownerOf(store: DataStore, name: string): string | undefined {
  for (const [unit, owned] of Object.entries(DATA_OWNERS) as [
    string,
    DataOwnership,
  ][]) {
    if (owned[store]?.includes(name)) return unit;
  }
  return undefined;
}
