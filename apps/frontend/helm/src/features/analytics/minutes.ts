import { ANALYTICS_EVENT_TYPES } from '@tropis/shared';
import type { MinutelyStat } from '../../lib/api';

export interface Minute {
  time: string;
  others: number;
  errors: number;
  /** Every type of the minute, for the tooltip. */
  types: MinutelyStat[];
}

const MINUTE = 60_000;
const MINUTES = 60;

/**
 * A row for each of the last 60 minutes up to `until`: how busy it was, and
 * how much of that was errors. The server lists only minutes with events;
 * left out here, a quiet half hour would look like no time at all.
 */
export function byMinute(
  data: MinutelyStat[],
  until: number,
  minute: (at: number) => string,
): Minute[] {
  // The clock of this device may be behind the server's.
  const last = Math.max(
    Math.floor(until / MINUTE) * MINUTE,
    ...data.map((stat) => stat.windowMs),
  );
  const rows = new Map<number, Minute>();
  for (let i = MINUTES - 1; i >= 0; i--) {
    const at = last - i * MINUTE;
    rows.set(at, { time: minute(at), others: 0, errors: 0, types: [] });
  }
  for (const stat of data) {
    const row = rows.get(stat.windowMs);
    if (!row) continue; // over an hour ago by now
    const error = stat.eventType === ANALYTICS_EVENT_TYPES.ERROR;
    row[error ? 'errors' : 'others'] += stat.count;
    row.types.push(stat);
  }
  return [...rows.values()];
}
