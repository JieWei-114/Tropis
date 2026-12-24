import { runner } from 'node-pg-migrate';
import { Client, type ClientConfig } from 'pg';
import { migrationDirs, migrationFiles } from '../migration-files';
import type { MigrationStatus, MigrationStore } from '../migrations';

const TABLE = 'pgmigrations';

/** node-pg-migrate's files and record, run with the other stores'. */
export async function postgresMigrations(
  connection: ClientConfig,
): Promise<MigrationStore> {
  const client = new Client(connection);
  await client.connect();

  const status = async (): Promise<MigrationStatus> => {
    const found = await client.query<{ present: boolean }>(
      'SELECT to_regclass($1) IS NOT NULL AS present',
      [TABLE],
    );
    const rows = found.rows[0].present
      ? (await client.query<{ name: string }>(`SELECT name FROM ${TABLE}`)).rows
      : [];
    const applied = rows.map((row) => row.name);
    return {
      applied,
      pending: migrationFiles('postgres')
        .map(({ id }) => id)
        .filter((id) => !applied.includes(id)),
      byHand: [],
    };
  };

  return {
    name: 'postgres',
    status,
    up: async ({ log }) => {
      const done = await runner({
        dbClient: client,
        dir: migrationDirs('postgres').map((dir) => `${dir}/*.js`),
        useGlob: true,
        direction: 'up',
        migrationsTable: TABLE,
        log,
      });
      return done.map((migration) => migration.name);
    },
    close: () => client.end(),
  };
}
