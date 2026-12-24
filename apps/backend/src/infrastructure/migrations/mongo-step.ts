/** What a Mongo migration is written with: its shape, and the index helper. */
import type { mongo } from 'mongoose';
import {
  indexMatches,
  indexOptions,
  type ExistingIndex,
  type IndexSpec,
} from '../documents/indexes';

type Db = mongo.Db;

/**
 * The default export of `migrations/mongo/<id>.ts`. It must be safe to run
 * again (a crash can come before the record that it ran) and must not drop
 * what the release still running reads (docs/deployment.md#migrations).
 */
export interface MongoMigration {
  /** One line: what the step changes and why. */
  description: string;
  up(db: Db, log: (line: string) => void): Promise<void>;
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
