/**
 * Applies the pending Mongo migrations (migrations-mongo/), in number order,
 * each once per database: index builds and other forward-only changes the
 * app no longer makes at boot. Idempotent; never drops data or indexes.
 *
 * Usage: make migrate-mongo
 *        MONGODB_URI=<uri> pnpm --filter @tropis/backend migrate:mongo
 *        MONGODB_URI=<uri> pnpm --filter @tropis/backend migrate:mongo:status
 */
import mongoose from 'mongoose';
import { MONGODB_URI, withDb } from './lib/db';
import {
  loadMigrations,
  migrationStatus,
  runMongoMigrations,
} from './lib/mongo-migrations';

async function main(): Promise<void> {
  const command = process.argv[2] ?? 'up';
  const migrations = loadMigrations();
  await withDb(async () => {
    const db = mongoose.connection.db;
    if (!db) throw new Error(`Not connected to ${MONGODB_URI}`);
    if (command === 'status') {
      const { applied, pending } = await migrationStatus(db, migrations);
      for (const r of applied) {
        console.log(`applied  ${r._id}  ${r.appliedAt.toISOString()}`);
      }
      for (const id of pending) console.log(`pending  ${id}`);
      return;
    }
    if (command !== 'up') {
      throw new Error(`Unknown command ${command}: use up or status`);
    }
    const applied = await runMongoMigrations(db, migrations, (line) =>
      console.log(line),
    );
    console.log(
      applied.length
        ? `Applied ${applied.length} Mongo migration(s).`
        : 'Mongo migrations are up to date.',
    );
  });
}

main().catch((err: Error) => {
  console.error(`migrate-mongo failed: ${err.message}`);
  process.exit(1);
});
