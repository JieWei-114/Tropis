import { createHash } from 'crypto';
import { setTimeout } from 'timers/promises';
import type { OnApplicationShutdown } from '@nestjs/common';
import { createClient, type ClickHouseClient } from '@clickhouse/client';
import type { MutualTls } from '../../../connections/tls';
import {
  probeCapability,
  WorkInProgressError,
  type CapabilityHealth,
} from '../../../capability';
import type { TenantId } from '../../../../kernel/keyspace';
import {
  OLAP_TENANT_SETTING,
  type OlapDriver,
  type OlapParams,
  type OlapRow,
} from '../../olap.port';

export interface ClickHouseOptions {
  url: string;
  username: string;
  password: string;
  database: string;
  tls?: MutualTls;
  /** Sockets kept open (CLICKHOUSE_MAX_OPEN_CONNECTIONS). */
  maxOpenConnections?: number;
}

/**
 * Inserts go through the server's async-insert buffer, which merges the
 * small per-event inserts of the consumers into large parts; waiting for
 * the flush keeps a failed write a rejected insert, so it is redelivered.
 */
export const CLICKHOUSE_INSERT_SETTINGS = {
  async_insert: 1,
  wait_for_async_insert: 1,
} as const;

/**
 * How long one deleteRows() call waits: a small table is done by then, and the
 * caller's own limit (MESSAGING_HANDLER_TIMEOUT_MS) is well above it.
 */
const DELETE_WAIT_MS = 8_000;
const DELETE_POLL_MS = 250;

/** `<database>.<table>`, or a table of the connection's own database. */
function nameOf(table: string): { database: string; name: string } {
  const dot = table.indexOf('.');
  return {
    database: table.slice(0, Math.max(0, dot)),
    name: table.slice(dot + 1),
  };
}

/** As the ClickHouse client wants its certificates. */
export function clickhouseTls(tls?: MutualTls) {
  return (
    tls && {
      ca_cert: Buffer.from(tls.ca),
      cert: Buffer.from(tls.cert),
      key: Buffer.from(tls.key),
    }
  );
}

/** OlapDriver over ClickHouse, reading and writing JSONEachRow. */
export class ClickHouseOlapDriver implements OlapDriver, OnApplicationShutdown {
  private readonly ch: ClickHouseClient;
  private readonly inFlight = new Set<Promise<unknown>>();

  constructor(options: ClickHouseOptions, client?: ClickHouseClient) {
    this.ch =
      client ??
      createClient({
        url: options.url,
        username: options.username,
        password: options.password,
        database: options.database,
        max_open_connections: options.maxOpenConnections,
        tls: clickhouseTls(options.tls),
      });
  }

  async insert(table: string, rows: readonly object[]): Promise<void> {
    const write = this.ch.insert({
      table,
      values: [...rows],
      format: 'JSONEachRow',
      clickhouse_settings: CLICKHOUSE_INSERT_SETTINGS,
    });
    this.inFlight.add(write);
    try {
      await write;
    } finally {
      this.inFlight.delete(write);
    }
  }

  async query(
    sql: string,
    params: OlapParams,
    tenantId?: TenantId,
  ): Promise<OlapRow[]> {
    const result = await this.ch.query({
      query: sql,
      query_params: params,
      format: 'JSONEachRow',
      ...(tenantId && {
        clickhouse_settings: { [OLAP_TENANT_SETTING]: tenantId },
      }),
    });
    return result.json<OlapRow>();
  }

  /**
   * A mutation, not `DELETE FROM`: that one only hides the rows until some
   * later merge, and an erased person's data must leave the disk.
   *
   * It rewrites whole parts, which on a big table takes longer than anybody
   * waits here, so it is only submitted, and then looked for in
   * system.mutations. The hash of `id` in its condition is always true, and is
   * how the next call finds it instead of submitting another. The rows are
   * gone when no such mutation is unfinished and none is left to read.
   */
  async deleteRows(
    table: string,
    where: string,
    params: OlapParams,
    id: string,
  ): Promise<void> {
    const mark = createHash('sha256').update(id).digest('hex');
    const until = Date.now() + DELETE_WAIT_MS;
    for (;;) {
      const running = await this.unfinishedMutation(table, mark);
      if (!running) {
        const left = await this.query(
          `SELECT 1 FROM ${table} WHERE ${where} LIMIT 1`,
          params,
        );
        if (!left.length) return;
        await this.ch.command({
          query: `ALTER TABLE ${table} DELETE WHERE (${where}) AND '${mark}' != ''`,
          query_params: params,
          clickhouse_settings: { mutations_sync: '0' },
        });
      } else if (Date.now() >= until) {
        // ClickHouse tries it again by itself, but somebody has to look.
        if (running.failure) {
          throw new Error(`Deletion from ${table} fails: ${running.failure}`);
        }
        throw new WorkInProgressError(`Deletion from ${table} is not done yet`);
      }
      await setTimeout(DELETE_POLL_MS);
    }
  }

  private async unfinishedMutation(
    table: string,
    mark: string,
  ): Promise<{ failure: string } | undefined> {
    const rows = await this.query(
      `SELECT latest_fail_reason AS failure FROM system.mutations
       WHERE database = if({database:String} = '', currentDatabase(), {database:String})
         AND table = {name:String} AND NOT is_done AND position(command, {mark:String}) > 0
       ORDER BY failure DESC LIMIT 1`,
      { ...nameOf(table), mark },
    );
    return rows[0] as { failure: string } | undefined;
  }

  async sortingKey(table: string): Promise<string[]> {
    const rows = await this.query(
      `SELECT sorting_key FROM system.tables
       WHERE database = if({database:String} = '', currentDatabase(), {database:String})
         AND name = {name:String}`,
      nameOf(table),
    );
    if (!rows.length) throw new Error(`OLAP table ${table} does not exist`);
    const sortingKey = rows[0].sorting_key;
    return (typeof sortingKey === 'string' ? sortingKey : '')
      .split(',')
      .map((column) => column.trim())
      .filter(Boolean);
  }

  health(): Promise<CapabilityHealth> {
    return probeCapability('clickhouse', async () => {
      const result = await this.ch.ping();
      if (!result.success) throw result.error;
    });
  }

  /** Waits for inserts in flight (each holds its request until the async-insert flush) before closing. */
  async onApplicationShutdown(): Promise<void> {
    await Promise.allSettled([...this.inFlight]);
    await this.ch.close().catch(() => undefined);
  }
}
