import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useUsers } from '../tanstack/useUsersQuery';

const listUsers = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', () => ({ listUsers }));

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
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useUsers(), { wrapper });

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
