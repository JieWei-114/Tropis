import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi, type Mock } from 'vitest';
import { ApiRequestError } from '@tropis/sdk';

vi.mock('../../../lib/api', () => ({
  getToken: vi.fn(() => null),
  getUserRoles: vi.fn(),
  setUserRoles: vi.fn(),
  fetchCurrentUser: vi.fn(),
  // The auth store (who is signed in) subscribes to token changes.
  onTokenChange: vi.fn(),
  setToken: vi.fn(),
  restoreSession: vi.fn(),
  logout: vi.fn(),
}));

import * as api from '../../../lib/api';
import { useAuthStore } from '../../../state/zustand/authStore';
import { useUserRoles } from '../useUserRoles';

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('useUserRoles', () => {
  // Reproduces the gap: `isAdmin` came from the roles signed into the token,
  // so a demoted admin kept the admin controls until it expired.
  it('asks the server whether the signed-in user is an admin', async () => {
    (api.getUserRoles as Mock).mockResolvedValue({
      items: [],
      nextPageToken: '',
      totalSize: 0,
    });
    (api.fetchCurrentUser as Mock).mockResolvedValue({
      userId: 'u1',
      email: 'a@b.test',
      roles: ['admin'],
    });
    useAuthStore.setState({ authed: false });
    const { result } = renderHook(() => useUserRoles(), { wrapper });
    expect(result.current.isAdmin).toBe(false);
    expect(api.fetchCurrentUser).not.toHaveBeenCalled();

    act(() => useAuthStore.setState({ authed: true }));
    await waitFor(() => expect(result.current.isAdmin).toBe(true));
    act(() => useAuthStore.setState({ authed: false }));
    expect(result.current.isAdmin).toBe(false);
  });

  it('reads every page of the roles listing into one map', async () => {
    (api.getUserRoles as Mock)
      .mockReset()
      .mockResolvedValueOnce({
        items: [{ userId: 'u1', roles: ['admin'] }],
        nextPageToken: 'next',
        totalSize: 2,
      })
      .mockResolvedValueOnce({
        items: [{ userId: 'u2', roles: ['viewer'] }],
        nextPageToken: '',
        totalSize: 2,
      });
    const { result } = renderHook(() => useUserRoles(), { wrapper });
    await waitFor(() =>
      expect(result.current.rolesByUser).toEqual({
        u1: ['admin'],
        u2: ['viewer'],
      }),
    );
    // Every page carries the query's signal, so leaving cancels the walk.
    const signal = { signal: expect.any(AbortSignal) as AbortSignal };
    expect(api.getUserRoles).toHaveBeenNthCalledWith(
      1,
      { pageSize: 100, pageToken: '' },
      signal,
    );
    expect(api.getUserRoles).toHaveBeenNthCalledWith(
      2,
      { pageSize: 100, pageToken: 'next' },
      signal,
    );
  });

  it('stops when the server repeats a page token', async () => {
    (api.getUserRoles as Mock).mockReset().mockResolvedValue({
      items: [{ userId: 'u1', roles: ['admin'] }],
      nextPageToken: 'same',
      totalSize: 9,
    });
    const { result } = renderHook(() => useUserRoles(), { wrapper });
    await waitFor(() =>
      expect(result.current.rolesByUser).toEqual({ u1: ['admin'] }),
    );
    expect(api.getUserRoles).toHaveBeenCalledTimes(2);
  });

  it('surfaces the problem title of a rejected role change', async () => {
    (api.getUserRoles as Mock).mockResolvedValue({
      items: [],
      nextPageToken: '',
      totalSize: 0,
    });
    (api.setUserRoles as Mock).mockRejectedValue(
      new ApiRequestError(409, {
        type: 'https://errors.tropis.dev/user-last-admin',
        title: 'The last admin of a tenant cannot be removed.',
        status: 409,
        code: 'USER_LAST_ADMIN',
      }),
    );
    const { result } = renderHook(() => useUserRoles(), { wrapper });

    let error: unknown;
    await act(async () => {
      error = await result.current.setRoles
        .mutateAsync({ id: 'u1', roles: ['viewer'] })
        .catch((e: unknown) => e);
    });

    expect((error as Error).message).toBe(
      'The last admin of a tenant cannot be removed.',
    );
  });
});
