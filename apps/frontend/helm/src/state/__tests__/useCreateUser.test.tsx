import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { User } from '../../lib/api';
import { queryKeys } from '../tanstack/queryClient';
import { isPendingUser, useCreateUser } from '../tanstack/useUsersQuery';

const createUser = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', () => ({ createUser }));

function setup() {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  client.setQueryData(queryKeys.users.list(), {
    pages: [{ users: [] as User[], nextPageToken: '', totalSize: 0 }],
    pageParams: [''],
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useCreateUser(), { wrapper });
  const rows = () =>
    client
      .getQueryData<{ pages: { users: User[] }[] }>(queryKeys.users.list())
      ?.pages.flatMap((p) => p.users) ?? [];
  return { result, rows };
}

const payload = (name: string) => ({
  name,
  email: `${name}@example.com`,
  password: 'hunter2-secret',
});

describe('useCreateUser', () => {
  // Reproduces the gap: the optimistic row spread the whole payload, password
  // included, into the query cache, all under the one id 'optimistic'.
  it('shows pending rows with display fields only and distinct ids', async () => {
    createUser.mockReturnValue(new Promise(() => {})); // never answers
    const { result, rows } = setup();

    act(() => {
      result.current.mutate(payload('ann'));
      result.current.mutate(payload('bob'));
    });

    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(JSON.stringify(rows())).not.toContain('hunter2-secret');
    expect(rows().every(isPendingUser)).toBe(true);
    expect(new Set(rows().map((u) => u.id)).size).toBe(2);
  });

  // Reproduces the gap: rolling back to the snapshot also removed the row of
  // a create that was still in flight.
  it('removes only the failed create’s row', async () => {
    let failAnn: (e: Error) => void = () => {};
    createUser.mockImplementation(({ name }: { name: string }) =>
      name === 'ann'
        ? new Promise((_, reject) => (failAnn = reject))
        : new Promise(() => {}),
    );
    const { result, rows } = setup();

    act(() => result.current.mutate(payload('ann')));
    await waitFor(() => expect(rows()).toHaveLength(1));
    act(() => result.current.mutate(payload('bob')));
    await waitFor(() => expect(rows()).toHaveLength(2));

    act(() => failAnn(new Error('conflict')));
    await waitFor(() => expect(rows().map((u) => u.name)).toEqual(['bob']));
  });
});
