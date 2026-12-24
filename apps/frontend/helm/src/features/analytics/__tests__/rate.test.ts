import { describe, expect, it } from 'vitest';
import { createRate, RATE_SECONDS } from '../rate';

const T = 1_700_000_000_000;

describe('createRate', () => {
  it('counts per second and leaves out the one under way', () => {
    const rate = createRate();
    // Two servers counted second T, one of them T + 2.
    rate.add(T, T + 1_010, 3, 0);
    rate.add(T, T + 1_020, 2, 1);
    rate.add(T + 2_000, T + 3_010, 7, 0);

    const [ago, all, errors] = rate.read(T + 4_500);

    expect(ago.slice(-3)).toEqual([-3, -2, -1]);
    expect(all.slice(-3)).toEqual([5, 0, 7]);
    expect(errors.slice(-3)).toEqual([1, 0, 0]);
  });

  // By arrival, the second and third fall into one second: a gap and a peak.
  it('draws a steady rate steadily, however the digests arrive', () => {
    const rate = createRate();
    const ahead = 3_600_000; // the server's clock, an hour ahead of ours
    rate.add(T + ahead, T + 1_900, 10, 0);
    rate.add(T + ahead + 1_000, T + 3_050, 10, 0);
    rate.add(T + ahead + 2_000, T + 3_900, 10, 0);

    const [, all] = rate.read(T + 4_100);

    expect(all.slice(-4)).toEqual([0, 10, 10, 10]);
  });

  // Slots are used again: a quiet spell must not show what was there before.
  it('forgets a second once it leaves the window', () => {
    const rate = createRate();
    rate.add(T, T + 1_000, 1, 0);

    const [, all] = rate.read(T + RATE_SECONDS * 1000 + 1_000);

    expect(all.every((count) => count === 0)).toBe(true);
  });
});
