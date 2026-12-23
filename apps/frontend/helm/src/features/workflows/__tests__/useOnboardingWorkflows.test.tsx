import type { ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

vi.mock('../../../lib/api', () => ({
  listOnboardingWorkflows: vi.fn(),
  watchOnboarding: vi.fn(),
}));

import * as api from '../../../lib/api';
import { useOnboardingWorkflows } from '../useOnboardingWorkflows';

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const run = (userId: string, status: string, startTime: string) => ({
  workflowId: `onboarding-${userId}`,
  userId,
  status,
  startTime,
  closeTime: status === 'RUNNING' ? null : startTime,
});
const list = (...items: ReturnType<typeof run>[]) => ({
  available: true,
  summary: { running: 0, completed: 0 },
  items,
});

describe('useOnboardingWorkflows', () => {
  beforeEach(() => {
    // A stream on which nothing happens.
    (api.watchOnboarding as Mock).mockReset().mockReturnValue({
      [Symbol.asyncIterator]: () => ({
        next: () => new Promise(() => undefined),
      }),
    });
  });

  it('watches the run that ends first, reads the list again when it did, and goes on to the next', async () => {
    const [a, b] = ['2026-01-01T00:00:00Z', '2026-01-01T00:00:05Z'];
    (api.listOnboardingWorkflows as Mock)
      .mockResolvedValueOnce(
        list(run('u2', 'RUNNING', b), run('u1', 'RUNNING', a)),
      )
      .mockResolvedValue(
        list(run('u2', 'RUNNING', b), run('u1', 'COMPLETED', a)),
      );
    (api.watchOnboarding as Mock).mockImplementationOnce(function* () {
      yield run('u1', 'RUNNING', a);
      yield run('u1', 'COMPLETED', a);
    });
    const { result, unmount } = renderHook(() => useOnboardingWorkflows(), {
      wrapper,
    });
    await waitFor(
      () => expect(result.current.byUser.get('u1')?.status).toBe('COMPLETED'),
      { timeout: 4_000 },
    );
    const watched = (api.watchOnboarding as Mock).mock.calls as [
      string,
      { signal: AbortSignal },
    ][];
    expect(watched.map(([userId]) => userId)).toEqual(['u1', 'u2']);
    unmount();
    expect(watched[1][1].signal.aborted).toBe(true);
  });

  it('opens no stream when nothing runs', async () => {
    (api.listOnboardingWorkflows as Mock).mockResolvedValue(
      list(run('u1', 'COMPLETED', '2026-01-01T00:00:00Z')),
    );
    const { result } = renderHook(() => useOnboardingWorkflows(), { wrapper });
    await waitFor(() => expect(result.current.data.available).toBe(true));
    expect(api.watchOnboarding).not.toHaveBeenCalled();
  });

  it('indexes executions by user and keeps the ISO timestamps', async () => {
    (api.listOnboardingWorkflows as Mock).mockResolvedValue({
      available: true,
      summary: { running: 1, completed: 0 },
      items: [
        {
          workflowId: 'onboarding-u1',
          userId: 'u1',
          status: 'RUNNING',
          startTime: '2026-09-30T08:15:00.000Z',
          closeTime: null,
        },
      ],
    });
    const { result } = renderHook(() => useOnboardingWorkflows(), { wrapper });
    await waitFor(() => expect(result.current.data.available).toBe(true));
    expect(result.current.byUser.get('u1')).toMatchObject({
      status: 'RUNNING',
      startTime: '2026-09-30T08:15:00.000Z',
      closeTime: null,
    });
  });

  it('reports unavailable with no executions before the first answer', () => {
    (api.listOnboardingWorkflows as Mock).mockReturnValue(
      new Promise(() => undefined),
    );
    const { result } = renderHook(() => useOnboardingWorkflows(), { wrapper });
    expect(result.current.data).toEqual({
      available: false,
      summary: { running: 0, completed: 0 },
      items: [],
    });
    expect(result.current.byUser.size).toBe(0);
  });
});
