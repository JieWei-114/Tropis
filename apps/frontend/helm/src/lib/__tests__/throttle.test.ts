import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { throttle } from '../throttle';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

// Reproduces the gap: calls inside the window were dropped, so the numbers
// stayed at what they were before the end of a burst.
it('runs at once, then once more for what came in between', () => {
  const fn = vi.fn();
  const throttled = throttle(fn, 100);
  for (let i = 0; i < 5; i++) throttled();
  expect(fn).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(100);
  expect(fn).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(1_000);
  expect(fn).toHaveBeenCalledTimes(2);

  throttled();
  throttled();
  throttled.cancel();
  vi.advanceTimersByTime(1_000);
  expect(fn).toHaveBeenCalledTimes(3);
});
