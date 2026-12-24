import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useUserSearch, useUsers } from '../api/queries';

const { listUsers, searchUsers } = vi.hoisted(() => ({
  listUsers: vi.fn(),
  searchUsers: vi.fn(),
}));
vi.mock('../../../lib/api', () => ({ listUsers, searchUsers }));

function inQueryClient() {
  const client = new QueryClient();
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

const user = (id: string) => ({
  id,
  name: id,
  email: `${id}@example.com`,
  age: 30,
  status: 'active' as const,
  loginCount: 0,
  roles: ['member'],
});

describe('useUsers', () => {
  // Reproduces the gap: only the first 20 users ever loaded; the 21st and
  // after could not be reached.
  it('reads further pages by their token until the last one', async () => {
    listUsers
      .mockResolvedValueOnce({
        users: [user('a')],
        nextPageToken: 't2',
        totalSize: 2,
      })
      .mockResolvedValueOnce({
        users: [user('b')],
        nextPageToken: '',
        totalSize: 2,
      });
    const { result } = renderHook(() => useUsers(), {
      wrapper: inQueryClient(),
    });

    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    await act(() => result.current.fetchNextPage());

    await waitFor(() => expect(result.current.hasNextPage).toBe(false));
    expect(
      result.current.data?.pages.flatMap((p) => p.users.map((u) => u.id)),
    ).toEqual(['a', 'b']);
    expect(listUsers).toHaveBeenLastCalledWith(
      { pageSize: 20, pageToken: 't2' },
      expect.objectContaining({
        signal: expect.any(AbortSignal) as AbortSignal,
      }),
    );
  });
});

describe('useUserSearch', () => {
  afterEach(() => vi.useRealTimers());

  // Reproduces the gap: whoever searched right after adding somebody read
  // "nobody matches" until they typed again.
  it('finds somebody the search engine hears of a moment later', async () => {
    vi.useFakeTimers();
    searchUsers.mockResolvedValueOnce([]).mockResolvedValue([user('new')]);

    const { result } = renderHook(() => useUserSearch('new'), {
      wrapper: inQueryClient(),
    });
    await act(() => vi.advanceTimersByTimeAsync(10_000));

    expect(result.current.data).toEqual([user('new')]);
    expect(searchUsers).toHaveBeenCalledTimes(2);
  });

  it('stops asking for a name nobody has', async () => {
    vi.useFakeTimers();
    searchUsers.mockReset().mockResolvedValue([]);

    renderHook(() => useUserSearch('nobody'), { wrapper: inQueryClient() });
    await act(() => vi.advanceTimersByTimeAsync(60_000));

    expect(searchUsers).toHaveBeenCalledTimes(3);
  });
});
