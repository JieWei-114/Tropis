import { describe, expect, it } from 'vitest';
import { createRate, RATE_SECONDS } from '../rate';

const T = 1_700_000_000_000;

describe('createRate', () => {
  it('counts per second and leaves out the one under way', () => {
    const rate = createRate();
    rate.add(T, false);
    rate.add(T + 900, true);
    rate.add(T + 2_000, false);

    const [ago, all, errors] = rate.read(T + 2_500);

    expect(ago.slice(-2)).toEqual([-2, -1]);
    expect(all.slice(-2)).toEqual([2, 0]);
    expect(errors.slice(-2)).toEqual([1, 0]);
  });

  // Slots are used again: a quiet spell must not show what was there before.
  it('forgets a second once it leaves the window', () => {
    const rate = createRate();
    rate.add(T, false);

    const [, all] = rate.read(T + RATE_SECONDS * 1000 + 1_000);

    expect(all.every((count) => count === 0)).toBe(true);
  });
});
