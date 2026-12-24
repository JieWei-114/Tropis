import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useTrackingInsights } from '../api/queries';
import { usePresenceStore } from '../../../state/zustand/presenceStore';

const fetchTrackingInsights = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', () => ({ api: { fetchTrackingInsights } }));

beforeEach(() => {
  vi.useFakeTimers();
  fetchTrackingInsights.mockResolvedValue({});
});
afterEach(() => {
  vi.useRealTimers();
  usePresenceStore.setState({ streamOpen: false });
});

// Reproduces the gap: the page polled every 15 s although every change was
// pushed to it.
it('polls only while no push can arrive', async () => {
  usePresenceStore.setState({ streamOpen: true });
  const client = new QueryClient();
  renderHook(() => useTrackingInsights(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(fetchTrackingInsights).toHaveBeenCalledTimes(1);

  act(() => usePresenceStore.setState({ streamOpen: false }));
  await act(() => vi.advanceTimersByTimeAsync(31_000));
  expect(fetchTrackingInsights).toHaveBeenCalledTimes(3);
});
