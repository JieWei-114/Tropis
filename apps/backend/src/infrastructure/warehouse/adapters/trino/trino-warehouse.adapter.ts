import { isTenantId, type TenantId } from '../../../../kernel/keyspace';
import {
  CapabilityUnavailableError,
  probeCapability,
  type CapabilityHealth,
} from '../../../capability';
import type {
  WarehousePort,
  WarehouseRead,
  WarehouseValue,
} from '../../warehouse.port';

/** One page of an answer (Trino's client protocol). */
interface TrinoPage {
  /** Where the next page is; absent on the last. */
  nextUri?: string;
  data?: WarehouseValue[][];
  error?: { message: string; errorName: string };
}

export interface TrinoOptions {
  /** e.g. http://trino:8080 */
  url: string;
  /** Shown in Trino's list of queries. */
  user: string;
}

/** Trino holds a request open at most a second while it has nothing to say. */
const PAGE_TIMEOUT_MS = 30_000;
/** Trino ends a query itself after this, also when nobody reads it any more. */
const MAX_RUN_TIME = '5m';

const NAME = /^[a-z_][a-z0-9_]*$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** WarehousePort over the REST protocol of Trino, catalog `lake`. */
export class TrinoWarehouseAdapter implements WarehousePort {
  constructor(private readonly options: TrinoOptions) {}

  async read(
    tenantId: TenantId,
    query: WarehouseRead,
    signal?: AbortSignal,
  ): Promise<WarehouseValue[][]> {
    const rows: WarehouseValue[][] = [];
    let page = await this.call(`${this.options.url}/v1/statement`, {
      method: 'POST',
      body: statement(tenantId, query),
      signal,
    });
    try {
      for (;;) {
        if (page.error) {
          throw new Error(
            `Trino ${page.error.errorName}: ${page.error.message}`,
          );
        }
        for (const row of page.data ?? []) rows.push(row);
        if (!page.nextUri) return rows;
        page = await this.call(page.nextUri, { signal });
      }
    } finally {
      // Not read to its end: nobody else would tell Trino.
      if (page.nextUri && !page.error) {
        await this.fetch(page.nextUri, { method: 'DELETE' }).catch(
          () => undefined,
        );
      }
    }
  }

  health(): Promise<CapabilityHealth> {
    return probeCapability('trino', async () => {
      const res = await this.fetch(`${this.options.url}/v1/info`);
      const { starting } = (await res.json()) as { starting?: boolean };
      if (!res.ok || starting) throw new Error('Trino is not ready');
    });
  }

  private async call(url: string, init: RequestInit): Promise<TrinoPage> {
    let res: Response;
    try {
      res = await this.fetch(url, init);
    } catch (err) {
      init.signal?.throwIfAborted();
      throw new CapabilityUnavailableError('warehouse', { cause: err });
    }
    if (res.status >= 500) {
      throw new CapabilityUnavailableError('warehouse', {
        cause: `HTTP ${res.status}`,
      });
    }
    if (!res.ok) throw new Error(`Trino answered HTTP ${res.status}`);
    return (await res.json()) as TrinoPage;
  }

  private fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const timeout = AbortSignal.timeout(PAGE_TIMEOUT_MS);
    return fetch(url, {
      ...init,
      headers: {
        'X-Trino-User': this.options.user,
        'X-Trino-Source': 'tropis-backend',
        'X-Trino-Catalog': 'lake',
        'X-Trino-Session': `query_max_run_time=${MAX_RUN_TIME}`,
      },
      signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
    });
  }
}

/** Each part is checked against its own narrow shape, so none can add SQL. */
function statement(tenantId: TenantId, query: WarehouseRead): string {
  const { columns, dayColumn, firstDay, lastDay, limit } = query;
  const names = [...query.table.split('.'), ...columns, dayColumn];
  if (
    !isTenantId(tenantId) ||
    !columns.length ||
    !names.every((name) => NAME.test(name)) ||
    ![firstDay, lastDay].every((day) => DAY.test(day)) ||
    !Number.isSafeInteger(limit)
  ) {
    throw new Error('Invalid warehouse read');
  }
  return [
    `SELECT ${columns.join(', ')} FROM ${query.table}`,
    `WHERE tenant_id = '${tenantId}'`,
    `AND ${dayColumn} BETWEEN DATE '${firstDay}' AND DATE '${lastDay}'`,
    `ORDER BY ${columns.map((_, i) => i + 1).join(', ')}`,
    `LIMIT ${limit}`,
  ].join(' ');
}
