import type { TenantId } from '../../kernel/keyspace';
import type { HealthCheckable } from '../capability';

/**
 * Warehouse — the history the data platform keeps, for background work only:
 * an answer takes seconds to minutes and the engine may be off, so no request
 * waits for it. What a page shows comes from OLAP.
 *
 * The engine knows nothing of tenants, so a caller never writes SQL. It names a
 * table, columns and a period, and the port builds the query around the tenant.
 */
export const WAREHOUSE = Symbol('WAREHOUSE');

export type WarehouseValue = string | number | boolean | null;

export interface WarehouseRead {
  /** `schema.table`; it has a `tenant_id` column. */
  table: string;
  columns: readonly string[];
  /** The date column the period is about; rows come sorted by the columns. */
  dayColumn: string;
  /** YYYY-MM-DD, both included. */
  firstDay: string;
  lastDay: string;
  /** The first rows only; the answer is held in memory. */
  limit: number;
}

export interface WarehousePort extends HealthCheckable {
  /**
   * The tenant's rows, each in the order of `columns`. Aborting ends the query
   * in the engine too.
   */
  read(
    tenantId: TenantId,
    query: WarehouseRead,
    signal?: AbortSignal,
  ): Promise<WarehouseValue[][]>;
}

export const WAREHOUSE_ADAPTERS = ['trino', 'disabled'] as const;
export type WarehouseAdapterName = (typeof WAREHOUSE_ADAPTERS)[number];
