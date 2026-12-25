import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createClient, type ClickHouseClient } from '@clickhouse/client';
import type { MutualTls } from '../../connections/tls';
import { clickhouseTls } from '../../olap/adapters/clickhouse/clickhouse-olap.driver';
import { migrationFiles } from '../migration-files';
import type { MigrationStatus, MigrationStore } from '../migrations';

const TABLE = 'logs.schema_migrations';

export interface ClickHouseMigration {
  id: string;
  /** `-- only-if-table: <table>`: for installs that have that old table. */
  onlyIfTable?: string;
  /** `-- by-hand: <why>`: a deploy leaves it alone. */
  byHand?: string;
  statements: string[];
}

/** Reads a file: its directives, and its statements, each ended by a `;`. */
export function parseMigration(id: string, sql: string): ClickHouseMigration {
  const directive = (name: string) =>
    new RegExp(`^-- ${name}: (.+)$`, 'm').exec(sql)?.[1];
  return {
    id,
    onlyIfTable: directive('only-if-table'),
    byHand: directive('by-hand'),
    statements: sql
      // A comment can hold a `;`. No string literal here holds `--`.
      .replace(/--.*$/gm, '')
      .split(';')
      .map((statement) => statement.trim())
      .filter(Boolean),
  };
}

export function loadClickHouseMigrations(): ClickHouseMigration[] {
  return migrationFiles('clickhouse').map(({ id, path }) =>
    parseMigration(id, readFileSync(path, 'utf8')),
  );
}

export function clickhouseMigrations(options: {
  url: string;
  username: string;
  password: string;
  tls?: MutualTls;
}): MigrationStore {
  const ch: ClickHouseClient = createClient({
    ...options,
    tls: clickhouseTls(options.tls),
    // One session, so that a `SET` holds for the statements after it.
    session_id: randomUUID(),
    max_open_connections: 1,
    request_timeout: 30 * 60_000,
  });
  const migrations = loadClickHouseMigrations();

  const rows = async <T>(query: string, params: Record<string, string> = {}) =>
    (
      await ch.query({ query, query_params: params, format: 'JSONEachRow' })
    ).json<T>();

  const exists = async (table: string) => {
    const [{ result }] = await rows<{ result: number }>(
      `EXISTS TABLE ${table}`,
    );
    return result === 1;
  };

  const status = async (): Promise<MigrationStatus> => {
    // Looking changes nothing: a server nobody migrated has no table yet.
    const done = (await exists(TABLE))
      ? await rows<{ id: string }>(
          `SELECT DISTINCT id FROM ${TABLE} ORDER BY id`,
        )
      : [];
    const applied = done.map((row) => row.id);
    const open = migrations.filter((m) => !applied.includes(m.id));
    return {
      applied,
      pending: open.filter((m) => !m.byHand).map((m) => m.id),
      byHand: open.flatMap((m) =>
        m.byHand ? [{ id: m.id, why: m.byHand }] : [],
      ),
    };
  };

  return {
    name: 'clickhouse',
    status,
    up: async ({ log, confirmed = [] }) => {
      await ch.command({ query: 'CREATE DATABASE IF NOT EXISTS logs' });
      await ch.command({
        query: `CREATE TABLE IF NOT EXISTS ${TABLE}
          (id String, applied_at DateTime DEFAULT now())
          ENGINE = MergeTree() ORDER BY id`,
      });
      const before = await status();
      const ran: string[] = [];
      for (const migration of migrations) {
        const { id, onlyIfTable, byHand, statements } = migration;
        if (before.applied.includes(id)) continue;
        const needed = !onlyIfTable || (await exists(onlyIfTable));
        if (needed && byHand && !confirmed.includes(id)) continue;
        log(needed ? id : `${id}: not needed, there is no ${onlyIfTable}`);
        if (needed) {
          for (const query of statements) await ch.command({ query });
        }
        await ch.insert({
          table: TABLE,
          values: [{ id }],
          format: 'JSONEachRow',
        });
        ran.push(id);
      }
      return ran;
    },
    close: () => ch.close(),
  };
}
