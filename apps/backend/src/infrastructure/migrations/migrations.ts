import { createLogger } from '../../kernel/observability/logger';
import type { MigrationStoreName } from './migration-files';

export interface MigrationStatus {
  applied: string[];
  pending: string[];
  /** Pending, but only an operator applies them (`byHand`), and why. */
  byHand: { id: string; why: string }[];
}

/** One database and the record it keeps of the migrations it has had. */
export interface MigrationStore {
  readonly name: MigrationStoreName;
  status(): Promise<MigrationStatus>;
  /** Applies what is pending, in order; returns the ids it applied. */
  up(options: MigrateOptions): Promise<string[]>;
  close(): Promise<void>;
}

export interface MigrateOptions {
  log: (line: string) => void;
  /** Ids of by-hand migrations an operator named. */
  confirmed?: readonly string[];
}

const logger = createLogger('migrate');

/**
 * Applies what is pending in every store, one after the other. The first
 * failure ends it: the release that needs the schema must not start, and the
 * next run goes on where this one stopped.
 */
export async function migrate(
  stores: readonly MigrationStore[],
  confirmed: readonly string[] = [],
): Promise<void> {
  const unknown = new Set(confirmed);
  for (const store of stores) {
    const applied = await store.up({
      confirmed,
      log: (line) => logger.info('step', line, { store: store.name }),
    });
    const { byHand } = await store.status();
    [...applied, ...byHand.map(({ id }) => id)].forEach((id) =>
      unknown.delete(id),
    );
    for (const { id, why } of byHand) {
      logger.warn('left-to-an-operator', `${id} is not applied: ${why}`, {
        store: store.name,
      });
    }
    logger.info('store-done', `${applied.length} applied`, {
      store: store.name,
      applied,
    });
  }
  if (unknown.size) {
    throw new Error(`Nothing pending is named ${[...unknown].join(', ')}`);
  }
}
