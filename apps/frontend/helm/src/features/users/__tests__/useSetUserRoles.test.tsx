import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi, type Mock } from 'vitest';
import { ApiRequestError } from '@tropis/sdk';

vi.mock('../../../lib/api', () => ({ setUserRoles: vi.fn() }));

import * as api from '../../../lib/api';
import { useSetUserRoles } from '../api/mutations';

function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      {children}
    </QueryClientProvider>
  );
}

describe('useSetUserRoles', () => {
  it('surfaces the problem title of a rejected role change', async () => {
    (api.setUserRoles as Mock).mockRejectedValue(
      new ApiRequestError(409, {
        type: 'https://errors.tropis.dev/user-last-admin',
        title: 'The last admin of a tenant cannot be removed.',
        status: 409,
        code: 'USER_LAST_ADMIN',
      }),
    );
    const { result } = renderHook(() => useSetUserRoles(), { wrapper });

    let error: unknown;
    await act(async () => {
      error = await result.current
        .mutateAsync({ id: 'u1', roles: ['viewer'] })
        .catch((e: unknown) => e);
    });

    expect((error as Error).message).toBe(
      'The last admin of a tenant cannot be removed.',
    );
  });
});
