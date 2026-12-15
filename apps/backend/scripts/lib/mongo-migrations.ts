/**
 * The Mongo migration runner's library: the step contract, the ordered
 * loader, the runner and the index helper. scripts/mongo-migrate.ts is its
 * CLI; the integration tests call runMongoMigrations on their containers.
 *
 * A step is `migrations-mongo/<NNNN>-<name>.ts` with a default export
 * `MongoMigration`. Steps run in number order, each at most once per
 * database: the runner records `{ _id: <file name>, appliedAt }` in
 * `schema_migrations` after a step succeeds. Every step is idempotent and
 * non-destructive (it creates, never drops data or indexes), so running one
 * again after a crash before its record was written is safe.
 */
import { readdirSync } from 'fs';
import * as path from 'path';
import type { mongo } from 'mongoose';
import {
  indexMatches,
  indexOptions,
  type ExistingIndex,
  type IndexSpec,
} from '../../src/infrastructure/documents/indexes';

type Db = mongo.Db;

export interface MongoMigration {
  /** One line: what the step changes and why. */
  description: string;
  up(db: Db, log: (line: string) => void): Promise<void>;
}

export interface LoadedMigration extends MongoMigration {
  /** The file name without extension, e.g. `0001-user-indexes`. */
  id: string;
}

export const MIGRATIONS_COLLECTION = 'schema_migrations';
export const MIGRATIONS_DIR = path.resolve(
  __dirname,
  '..',
  '..',
  'migrations-mongo',
);

const STEP_FILE = /^(\d{4})-[a-z0-9-]+\.ts$/;

interface MigrationRecord {
  _id: string;
  appliedAt: Date;
}

/** Every step in the directory, in number order; a duplicate number fails. */
export function loadMigrations(dir = MIGRATIONS_DIR): LoadedMigration[] {
  const files = readdirSync(dir)
    .filter((f) => STEP_FILE.test(f))
    .sort();
  const numbers = new Set<string>();
  return files.map((file) => {
    const number = file.slice(0, 4);
    if (numbers.has(number)) {
      throw new Error(`Two Mongo migrations are numbered ${number}`);
    }
    numbers.add(number);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require(path.join(dir, file)) as { default?: MongoMigration };
    if (!mod.default || typeof mod.default.up !== 'function') {
      throw new Error(`${file} has no default export with up()`);
    }
    return { ...mod.default, id: file.replace(/\.ts$/, '') };
  });
}

/** Applied and pending step ids. */
export async function migrationStatus(
  db: Db,
  migrations: readonly LoadedMigration[] = loadMigrations(),
): Promise<{ applied: MigrationRecord[]; pending: string[] }> {
  const applied = await db
    .collection<MigrationRecord>(MIGRATIONS_COLLECTION)
    .find({})
    .sort({ _id: 1 })
    .toArray();
  const done = new Set(applied.map((r) => r._id));
  return {
    applied,
    pending: migrations.filter((m) => !done.has(m.id)).map((m) => m.id),
  };
}

/** Runs every pending step in order; returns the ids it applied. */
export async function runMongoMigrations(
  db: Db,
  migrations: readonly LoadedMigration[] = loadMigrations(),
  log: (line: string) => void = () => undefined,
): Promise<string[]> {
  const records = db.collection<MigrationRecord>(MIGRATIONS_COLLECTION);
  const { pending } = await migrationStatus(db, migrations);
  const applied: string[] = [];
  for (const migration of migrations) {
    if (!pending.includes(migration.id)) continue;
    log(`${migration.id}: ${migration.description}`);
    await migration.up(db, (line) => log(`  ${line}`));
    await records.updateOne(
      { _id: migration.id },
      { $setOnInsert: { appliedAt: new Date() } },
      { upsert: true },
    );
    applied.push(migration.id);
  }
  return applied;
}

/**
 * Creates the index unless one that serves it already exists (whatever its
 * name, so an index an older release built under the driver's generated
 * name is kept). An index of the same name but another shape is an error
 * for the operator: this helper never drops one.
 */
export async function ensureIndex(
  db: Db,
  collection: string,
  spec: IndexSpec,
): Promise<'created' | 'exists'> {
  const coll = db.collection(collection);
  let existing: ExistingIndex[] = [];
  try {
    existing = (await coll.listIndexes().toArray()) as ExistingIndex[];
  } catch (err) {
    // NamespaceNotFound: the collection does not exist yet; createIndex makes it.
    if ((err as { code?: number }).code !== 26) throw err;
  }
  if (existing.some((index) => indexMatches(index, spec))) return 'exists';
  const clash = existing.find((index) => index.name === spec.name);
  if (clash) {
    throw new Error(
      `${collection}.${spec.name} exists with another shape (${JSON.stringify(clash.key)}); resolve it by hand`,
    );
  }
  await coll.createIndex({ ...spec.key }, indexOptions(spec));
  return 'created';
}
