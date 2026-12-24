import { existsSync, readdirSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';

export type MigrationStoreName = 'mongo' | 'postgres' | 'clickhouse' | 'neo4j';

export interface MigrationFile {
  /** The file name without extension: what the store records as applied. */
  id: string;
  path: string;
}

/**
 * A migration lives with the code that owns the table, in
 * `<owner>/migrations/<store>/`, so removing a feature removes them too. The
 * migrate image has all of a store's in one directory beside its bundle
 * (esbuild.config.mjs).
 */
const BUNDLED = join(__dirname, 'migrations');
const SOURCES = resolve(__dirname, '../..');

/**
 * Directories holding the store's migrations. The id orders them across all
 * owners, so a new one starts with the time it was written.
 */
export function migrationDirs(store: MigrationStoreName): string[] {
  if (existsSync(BUNDLED)) return [join(BUNDLED, store)];
  return readdirSync(SOURCES, { recursive: true, withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        entry.name === store &&
        basename(entry.parentPath) === 'migrations',
    )
    .map((entry) => join(entry.parentPath, entry.name));
}

const ID = /^\d{4,17}[-_][a-z0-9-]+$/;

/** The store's migrations in the order they run. Two of one id fail. */
export function migrationFiles(
  store: MigrationStoreName,
  dirs: readonly string[] = migrationDirs(store),
): MigrationFile[] {
  const files = dirs
    .flatMap((dir) => readdirSync(dir).map((name) => join(dir, name)))
    .filter(
      (path) => /\.(js|ts|sql|cypher)$/.test(path) && !path.endsWith('.d.ts'),
    )
    .map((path) => ({ id: basename(path, extname(path)), path }))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  files.forEach(({ id, path }, i) => {
    if (!ID.test(id)) {
      throw new Error(`${path}: name a migration <time>-<what-it-does>`);
    }
    if (id === files[i + 1]?.id) {
      throw new Error(`Two ${store} migrations are named ${id}`);
    }
  });
  return files;
}
