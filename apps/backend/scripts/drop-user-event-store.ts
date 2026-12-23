/**
 * Drops `user_event_store` (D-22), once nothing writes it: run it after the
 * release that stopped writing the store is the only one running
 * (docs/deployment.md#dropping-the-user-event-store).
 *
 *   MONGODB_URI='<uri>' pnpm --filter @tropis/backend contract:drop-user-event-store            # report only
 *   MONGODB_URI='<uri>' pnpm --filter @tropis/backend contract:drop-user-event-store --confirm  # drop
 */
import mongoose from 'mongoose';
import {
  DEFAULT_QUIET_HOURS,
  dropUserEventStore,
  USER_EVENT_STORE,
} from './lib/drop-user-event-store';
import { withDb } from './lib/db';

async function main(): Promise<void> {
  const confirm = process.argv.includes('--confirm');
  const outcome = await withDb(() =>
    dropUserEventStore(mongoose.connection.db!, { confirm }),
  );
  switch (outcome.kind) {
    case 'absent':
      console.log(`${USER_EVENT_STORE} does not exist; nothing to do.`);
      return;
    case 'still-written':
      console.error(
        `${USER_EVENT_STORE} was written at ${outcome.newest.toISOString()}, less than ${DEFAULT_QUIET_HOURS} h ago: a pod of an older release still runs. Not dropped.`,
      );
      process.exit(1);
      return;
    case 'dry-run':
      console.log(
        `${USER_EVENT_STORE}: ${outcome.count} documents, newest ${outcome.newest?.toISOString() ?? 'none'}. Run again with --confirm to drop it.`,
      );
      return;
    case 'dropped':
      console.log(`${USER_EVENT_STORE} dropped (${outcome.count} documents).`);
  }
}

main().catch((err: Error) => {
  console.error(`drop-user-event-store failed: ${err.message}`);
  process.exit(1);
});
