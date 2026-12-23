/**
 * The contract step of D-22: dropping `user_event_store`, the user event
 * store the backend no longer writes or reads. Destructive, so it is an
 * operator's deliberate step (scripts/drop-user-event-store.ts), not a
 * migration: migrations only ever create.
 *
 * Safe only once no process writes it any more: a pod of the release before
 * the store's removal would recreate the collection on its next write. So
 * it refuses while the newest event is younger than `quietHours`, and it
 * only reports unless `confirm` is set.
 */
import type { mongo } from 'mongoose';

export const USER_EVENT_STORE = 'user_event_store';
/** How long the store must have gone unwritten before it may be dropped. */
export const DEFAULT_QUIET_HOURS = 24;

export type DropOutcome =
  | { kind: 'absent' }
  | { kind: 'still-written'; newest: Date }
  | { kind: 'dry-run' | 'dropped'; count: number; newest?: Date };

export async function dropUserEventStore(
  db: mongo.Db,
  options: { confirm: boolean; quietHours?: number; now?: Date },
): Promise<DropOutcome> {
  const exists = await db
    .listCollections({ name: USER_EVENT_STORE }, { nameOnly: true })
    .hasNext();
  if (!exists) return { kind: 'absent' };
  const store = db.collection(USER_EVENT_STORE);
  const latest = await store
    .find({}, { projection: { occurredAt: 1 } })
    .sort({ occurredAt: -1 })
    .limit(1)
    .next();
  const newest =
    latest?.occurredAt instanceof Date ? latest.occurredAt : undefined;
  const quietMs = (options.quietHours ?? DEFAULT_QUIET_HOURS) * 3_600_000;
  const now = options.now ?? new Date();
  if (newest && now.getTime() - newest.getTime() < quietMs) {
    return { kind: 'still-written', newest };
  }
  const count = await store.estimatedDocumentCount();
  if (!options.confirm) return { kind: 'dry-run', count, newest };
  await store.drop();
  return { kind: 'dropped', count, newest };
}
