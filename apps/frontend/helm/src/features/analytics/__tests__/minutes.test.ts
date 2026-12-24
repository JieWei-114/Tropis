import { expect, it } from 'vitest';
import { byMinute } from '../components/MinutelyChart';

// Reproduces the gap: only minutes with events had a bar, side by side, so
// two busy minutes half an hour apart looked like one after the other.
it('has a place for every minute of the hour, quiet ones too', () => {
  const at = Date.UTC(2026, 0, 1, 12, 0);
  const minute = 60_000;
  const rows = byMinute(
    [
      { windowMs: at - 30 * minute, eventType: 'error', count: 2 },
      { windowMs: at, eventType: 'purchase', count: 3 },
      { windowMs: at - 90 * minute, eventType: 'purchase', count: 9 },
    ],
    at + 5 * minute + 7,
    (t) => new Date(t).toISOString().slice(11, 16),
  );
  expect(rows).toHaveLength(60);
  expect(rows.at(-1)).toMatchObject({ time: '12:05', others: 0, errors: 0 });
  expect(rows.filter((r) => r.others + r.errors > 0)).toMatchObject([
    { time: '11:30', errors: 2 },
    { time: '12:00', others: 3 },
  ]);
});
