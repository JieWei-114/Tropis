import { act, renderHook } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useUserView } from '../useUserView';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

// Reproduces the gap: the search went out 350 ms later with the URL it was
// typed on, and closed the map again.
it('keeps a map opened before the typing has paused, and the search', () => {
  const { result } = renderHook(
    () => ({ view: useUserView(), url: useLocation().search }),
    { wrapper: MemoryRouter },
  );

  act(() => result.current.view.search('ann'));
  act(() => result.current.view.toggleMap());
  act(() => void vi.advanceTimersByTime(1_000));

  expect(result.current.url).toBe('?q=ann&map=open');
  expect(result.current.view.text).toBe('ann');
});
