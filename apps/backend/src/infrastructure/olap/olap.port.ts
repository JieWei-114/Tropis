import type { TenantId } from '../../kernel/keyspace';
import type { HealthCheckable } from '../capability';

/**
 * OLAP — append-heavy analytical tables and aggregate queries.
 *
 * Tenancy rule: a table that holds tenant data has a `tenant_id` column that
 * leads its sorting key.
 *   - insert() takes a TenantId and stamps it as `tenant_id` on every row
 *     (a row naming another tenant is rejected), after checking once per
 *     table that `tenant_id` leads the table's sorting key.
 *   - query() takes a TenantId, binds it as the `tenant_id` parameter
 *     (callers cannot pass it), and rejects SQL without a
 *     `tenant_id = {tenant_id:String}` predicate outside comments and
 *     string literals. That check reads text, so it cannot see an `OR 1 = 1`
 *     or an unfiltered UNION branch; the fence is the database's: the query
 *     carries the tenant as the setting OLAP_TENANT_SETTING, and a row policy
 *     on every tenant table (migrations/clickhouse/0006) then shows
 *     that tenant's rows only.
 *   - insertGlobal() / queryGlobal() are the explicit opt-out for tables
 *     without tenant data and platform-scope rows. They run only inside
 *     runGlobal(), so a request handler cannot reach every tenant's rows by
 *     calling the wrong method.
 *
 * Parameters use the `{name:Type}` placeholder syntax and are bound by the
 * adapter, never interpolated into the SQL text.
 */
export const OLAP = Symbol('OLAP');

/** Parameter the port binds on every tenant-scoped query. */
export const OLAP_TENANT_PARAM = 'tenant_id';

/** Setting the row policies read; only the port sets it. */
export const OLAP_TENANT_SETTING = 'SQL_tenant_id';

export type OlapRow = Record<string, unknown>;
export type OlapParams = Record<string, unknown>;

export interface OlapPort extends HealthCheckable {
  /** Appends one tenant's rows (plain objects, one key per column). */
  insert(
    tenantId: TenantId,
    table: string,
    rows: readonly object[],
  ): Promise<void>;
  /** Appends rows that belong to no tenant; only inside runGlobal(). */
  insertGlobal(table: string, rows: readonly object[]): Promise<void>;
  /** Tenant-scoped query; see the tenancy rule above. */
  query<T extends OlapRow = OlapRow>(
    tenantId: TenantId,
    sql: string,
    params?: OlapParams,
  ): Promise<T[]>;
  /**
   * Deletes the tenant's rows that match `predicate` (SQL over the table's
   * columns; the port adds the tenant's own) and returns once they are gone
   * from disk. That can take longer than a caller may wait: it then throws
   * WorkInProgressError while the database goes on, and the same call later
   * finds the deletion it started, by `subject` (whose rows these are). For
   * erasing a person's data only: the database rewrites every part that holds
   * a match, and old rows otherwise go by the table's TTL.
   */
  deleteRows(
    tenantId: TenantId,
    table: string,
    predicate: string,
    params: OlapParams,
    subject: string,
  ): Promise<void>;
  /** Query across tenants, or of no tenant's data; only inside runGlobal(). */
  queryGlobal<T extends OlapRow = OlapRow>(
    sql: string,
    params?: OlapParams,
  ): Promise<T[]>;
}

/** Adapter-facing contract; tenancy checks live once in OlapClient. */
export interface OlapDriver extends HealthCheckable {
  insert(table: string, rows: readonly object[]): Promise<void>;
  /** With `tenantId`, the database shows the query that tenant's rows only. */
  query(
    sql: string,
    params: OlapParams,
    tenantId?: TenantId,
  ): Promise<OlapRow[]>;
  /**
   * Deletes the rows `where` matches; WorkInProgressError while that is not
   * done. `id` is the same for the same deletion.
   */
  deleteRows(
    table: string,
    where: string,
    params: OlapParams,
    id: string,
  ): Promise<void>;
  /** Columns of the table's sorting key, in order; empty when it has none. */
  sortingKey(table: string): Promise<string[]>;
}

export const OLAP_ADAPTERS = ['clickhouse', 'disabled'] as const;
export type OlapAdapterName = (typeof OLAP_ADAPTERS)[number];
