import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@tropis/sdk';

const api = vi.hoisted(() => ({
  setUserRoles: vi.fn(),
  deleteUser: vi.fn(),
  updateUser: vi.fn(),
}));
vi.mock('../../../lib/api', () => api);

import { useToastStore } from '../../../state/zustand/toastStore';
import { userKeys } from '../api/keys';
import {
  useDeleteUser,
  useReplaceUser,
  useSetUserRoles,
} from '../api/mutations';

const user = (id: string) => ({ id, name: id, email: `${id}@x.co` });
let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

describe('changing people', () => {
  beforeEach(() => {
    client = new QueryClient();
    useToastStore.getState().clear();
    client.setQueryData(userKeys.search('a'), [user('u1'), user('u2')]);
    client.setQueryData(userKeys.similar('u2'), [user('u1')]);
    client.setQueryData(userKeys.points(), [{ userId: 'u1' }]);
  });

  it('says why a role was not changed', async () => {
    api.setUserRoles.mockRejectedValue(
      new ApiRequestError(409, {
        type: 'https://errors.tropis.dev/user-last-admin',
        title: 'The last admin of a tenant cannot be removed.',
        status: 409,
        code: 'USER_LAST_ADMIN',
      }),
    );
    const { result } = renderHook(() => useSetUserRoles(), { wrapper });

    await act(() =>
      result.current
        .mutateAsync({ id: 'u1', roles: ['viewer'] })
        .catch(() => undefined),
    );

    expect(useToastStore.getState().toasts).toMatchObject([
      { type: 'error', message: expect.stringContaining('last admin') },
    ]);
  });

  // Reproduces the gap: only the directory was corrected, so someone deleted
  // from a search stayed in it, with a Delete button that answered 404.
  it('takes a deleted person out of every list', async () => {
    api.deleteUser.mockResolvedValue(undefined);
    const { result } = renderHook(() => useDeleteUser(), { wrapper });

    await act(() => result.current.mutateAsync('u1'));

    expect(client.getQueryData(userKeys.search('a'))).toEqual([user('u2')]);
    expect(client.getQueryData(userKeys.similar('u2'))).toEqual([]);
    expect(client.getQueryData(userKeys.points())).toEqual([]);
  });

  it('shows an edit in a search as well', async () => {
    const renamed = { ...user('u1'), name: 'Renamed' };
    api.updateUser.mockResolvedValue(renamed);
    const { result } = renderHook(() => useReplaceUser(), { wrapper });

    await act(() =>
      result.current.mutateAsync({
        id: 'u1',
        data: { name: 'Renamed', email: 'u1@x.co', status: 'active' },
      }),
    );

    expect(client.getQueryData(userKeys.search('a'))).toEqual([
      renamed,
      user('u2'),
    ]);
  });
});
