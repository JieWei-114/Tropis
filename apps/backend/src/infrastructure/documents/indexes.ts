import type { Model } from 'mongoose';
import { createLogger } from '../../common/observability/logger';
import { runGlobal } from '../../common/tenant/tenant.context';

/**
 * One index a collection must have. The module that owns the collection
 * declares it once (its `constants/`), and three places read that one
 * declaration: the schema (`Schema.index(spec.key, indexOptions(spec))`, so
 * development and tests build it through autoIndex), the Mongo migration
 * that creates it everywhere else (apps/backend/migrations-mongo), and the
 * boot check (assertIndexes).
 */
export interface IndexSpec {
  /** Explicit, so a migration re-run finds it by name. */
  name: string;
  key: Readonly<Record<string, 1 | -1>>;
  unique?: boolean;
  partialFilterExpression?: Readonly<Record<string, unknown>>;
  expireAfterSeconds?: number;
}

/** The options half of a spec, as Schema.index and createIndex take them. */
export function indexOptions(spec: IndexSpec): Record<string, unknown> {
  const options: Record<string, unknown> = { name: spec.name };
  if (spec.unique) options.unique = true;
  if (spec.partialFilterExpression) {
    options.partialFilterExpression = spec.partialFilterExpression;
  }
  if (spec.expireAfterSeconds !== undefined) {
    options.expireAfterSeconds = spec.expireAfterSeconds;
  }
  return options;
}

/** An index as listIndexes reports it. */
export interface ExistingIndex {
  name?: string;
  key: Record<string, unknown>;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  expireAfterSeconds?: number;
}

/**
 * Whether an existing index serves the spec: the same keys in the same
 * order and direction, the same uniqueness and the same partial filter.
 * A TTL must match too. The name is not compared, so an index an older
 * release built under the
 * driver's generated name still counts.
 */
export function indexMatches(
  existing: ExistingIndex,
  spec: IndexSpec,
): boolean {
  const want = Object.entries(spec.key);
  const have = Object.entries(existing.key);
  if (want.length !== have.length) return false;
  if (want.some(([k, v], i) => have[i][0] !== k || Number(have[i][1]) !== v)) {
    return false;
  }
  if (Boolean(existing.unique) !== Boolean(spec.unique)) return false;
  if (existing.expireAfterSeconds !== spec.expireAfterSeconds) return false;
  return (
    JSON.stringify(existing.partialFilterExpression ?? null) ===
    JSON.stringify(spec.partialFilterExpression ?? null)
  );
}

/** Code of NamespaceNotFound: listIndexes on a collection never written. */
const NAMESPACE_NOT_FOUND = 26;

export class MissingIndexError extends Error {
  constructor(collection: string, missing: readonly IndexSpec[]) {
    super(
      `${collection} is missing ${missing.map((m) => m.name).join(', ')}; ` +
        'run the Mongo migrations (pnpm --filter @tropis/backend migrate:mongo)',
    );
    this.name = 'MissingIndexError';
  }
}

const logger = createLogger('documents');

/**
 * Fails when the model's collection lacks one of `required`. A repository
 * calls it from onModuleInit for the indexes its correctness depends on
 * (a unique index that keeps two writers from creating the same record),
 * so a deployment whose migrations did not run stops at boot instead of
 * writing duplicates. Indexes are built by the migrations, never by app
 * boot outside development and test; with autoIndex on, `init()` first
 * waits for the build. Never drops anything.
 */
export async function assertIndexes(
  model: Model<any>,
  required: readonly IndexSpec[],
): Promise<void> {
  await runGlobal(() => model.init());
  let existing: ExistingIndex[];
  try {
    existing = (await model.collection
      .listIndexes()
      .toArray()) as ExistingIndex[];
  } catch (err) {
    if ((err as { code?: number }).code !== NAMESPACE_NOT_FOUND) throw err;
    existing = [];
  }
  const missing = required.filter(
    (spec) => !existing.some((index) => indexMatches(index, spec)),
  );
  if (!missing.length) return;
  const error = new MissingIndexError(model.collection.collectionName, missing);
  logger.error('index-missing', 'A required index is missing', error, {
    'db.collection.name': model.collection.collectionName,
    'db.index.names': missing.map((m) => m.name).join(','),
  });
  throw error;
}
