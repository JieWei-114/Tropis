import mongoose, { type mongo } from 'mongoose';
import type { MutualTls } from '../../connections/tls';
import { migrationFiles, type MigrationFile } from '../migration-files';
import type { MigrationStatus, MigrationStore } from '../migrations';
import type { MongoMigration } from '../mongo-step';

type Db = mongo.Db;

export interface LoadedMigration extends MongoMigration {
  id: string;
}

export const MIGRATIONS_COLLECTION = 'schema_migrations';

interface MigrationRecord {
  _id: string;
  appliedAt: Date;
}

export function loadMigrations(
  files: readonly MigrationFile[] = migrationFiles('mongo'),
): LoadedMigration[] {
  return files.map(({ id, path }) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require(path) as { default?: MongoMigration };
    if (typeof mod.default?.up !== 'function') {
      throw new Error(`${path} has no default export with up()`);
    }
    return { ...mod.default, id };
  });
}

export async function migrationStatus(
  db: Db,
  migrations: readonly LoadedMigration[] = loadMigrations(),
): Promise<MigrationStatus> {
  const records = await db
    .collection<MigrationRecord>(MIGRATIONS_COLLECTION)
    .find({})
    .sort({ _id: 1 })
    .toArray();
  const applied = records.map((r) => r._id);
  return {
    applied,
    pending: migrations.map((m) => m.id).filter((id) => !applied.includes(id)),
    // What removes data has scripts of its own (scripts/drop-*.ts).
    byHand: [],
  };
}

/** Runs every pending step in order; returns the ids it applied. */
export async function runMongoMigrations(
  db: Db,
  migrations: readonly LoadedMigration[] = loadMigrations(),
  log: (line: string) => void = () => undefined,
): Promise<string[]> {
  const { pending } = await migrationStatus(db, migrations);
  for (const migration of migrations) {
    if (!pending.includes(migration.id)) continue;
    log(`${migration.id}: ${migration.description}`);
    await migration.up(db, (line) => log(`${migration.id}: ${line}`));
    await db
      .collection<MigrationRecord>(MIGRATIONS_COLLECTION)
      .updateOne(
        { _id: migration.id },
        { $setOnInsert: { appliedAt: new Date() } },
        { upsert: true },
      );
  }
  return pending;
}

export async function mongoMigrations(
  uri: string,
  tls?: MutualTls,
): Promise<MigrationStore> {
  const connection = await mongoose
    .createConnection(uri, { autoIndex: false, ...tls })
    .asPromise();
  const db = connection.db!;
  return {
    name: 'mongo',
    status: () => migrationStatus(db),
    up: ({ log }) => runMongoMigrations(db, undefined, log),
    close: () => connection.close(),
  };
}
