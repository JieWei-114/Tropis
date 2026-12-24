/**
 * Outbox health snapshot — connects straight to MongoDB and reports the
 * `outbox` collection (src/infrastructure/outbox): row counts by status
 * (pending / dispatched / failed / dead / skipped) plus the 5 oldest open
 * rows (topic, event type, age) so a stuck relay or a DEAD row blocking its
 * aggregate is obvious at a glance (act on DEAD rows with outbox-dead.ts).
 *
 * Run: `make outbox-status`  (→ pnpm --filter @tropis/devtools outbox-status)
 */
import mongoose from 'mongoose';
import { MONGODB_PLACE, MONGODB_URI } from './lib/db';

const STATUSES = [
  'pending',
  'dispatched',
  'failed',
  'dead',
  'skipped',
] as const;

function age(from: Date): string {
  const s = Math.max(0, Math.floor((Date.now() - from.getTime()) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m${s % 60}s`;
  return `${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60)}m`;
}

async function main(): Promise<void> {
  let conn: mongoose.Connection;
  try {
    conn = await mongoose
      .createConnection(MONGODB_URI, { serverSelectionTimeoutMS: 3000 })
      .asPromise();
  } catch (err) {
    console.error(
      `✗ Cannot reach MongoDB at ${MONGODB_PLACE}` +
        `\n  (${err instanceof Error ? err.message.split('\n')[0] : String(err)})` +
        `\n  Start the core infra first: make up`,
    );
    process.exit(1);
  }

  const outbox = conn.collection('outbox');

  console.log(`Outbox @ ${MONGODB_PLACE}\n`);
  const byStatus = await outbox
    .aggregate<{
      _id: string;
      count: number;
    }>([{ $group: { _id: '$status', count: { $sum: 1 } } }])
    .toArray();
  const counts = new Map(byStatus.map((r) => [r._id, r.count]));
  for (const s of STATUSES) {
    console.log(`  ${s.padEnd(11)} ${counts.get(s) ?? 0}`);
  }
  for (const [s, c] of counts) {
    if (!(STATUSES as readonly string[]).includes(s))
      console.log(`  ${s.padEnd(11)} ${c}  (unexpected status)`);
  }

  const stuck = await outbox
    .find({ status: { $in: ['pending', 'failed', 'dead'] } })
    .sort({ createdAt: 1 })
    .limit(5)
    .toArray();

  if (stuck.length === 0) {
    console.log('\n  No open rows — relay is keeping up. ✓');
  } else {
    console.log('\n  Oldest open rows:');
    for (const row of stuck) {
      const created =
        row.createdAt instanceof Date
          ? row.createdAt
          : new Date(String(row.createdAt));
      console.log(
        `    [${String(row.status)}] ${String(row.topic)} ${String((row.event as { type?: string } | undefined)?.type)} ` +
          `— age ${age(created)}, attempts ${String(row.attempts ?? 0)}` +
          (row.lastError
            ? `, lastError: ${String(row.lastError).split('\n')[0]}`
            : ''),
      );
    }
  }

  await conn.close();
}

main().catch((err) => {
  console.error('outbox-status failed:', err);
  process.exit(1);
});
