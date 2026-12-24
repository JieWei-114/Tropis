import type { ReactNode } from 'react';
import { act, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi, type Mock } from 'vitest';

vi.mock('../../lib/api', () => ({
  getToken: vi.fn(() => null),
  getUserId: vi.fn(() => null),
  fetchCurrentUser: vi.fn(),
  // The auth store (who is signed in) subscribes to token changes.
  onTokenChange: vi.fn(),
  setToken: vi.fn(),
  restoreSession: vi.fn(),
  logout: vi.fn(),
}));

import * as api from '../../lib/api';
import { useAuthStore } from '../zustand/authStore';
import { Can } from '../Can';

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('Can', () => {
  // Reproduces the gap: `isAdmin` came from the roles signed into the token,
  // so a demoted admin kept the admin controls until it expired.
  it('shows what the server says the signed-in user may do', async () => {
    // Arrange
    (api.fetchCurrentUser as Mock).mockResolvedValue({
      userId: 'u1',
      email: 'a@b.test',
      roles: ['some-role'],
      permissions: ['user:create'],
    });
    useAuthStore.setState({ authed: false });
    render(
      <>
        <Can perm="user:create">create</Can>
        <Can perm="analytics:write">write</Can>
      </>,
      { wrapper },
    );
    expect(screen.queryByText('create')).toBeNull();
    expect(api.fetchCurrentUser).not.toHaveBeenCalled();

    // Act
    act(() => useAuthStore.setState({ authed: true }));

    // Assert
    expect(await screen.findByText('create')).toBeInTheDocument();
    expect(screen.queryByText('write')).toBeNull();

    act(() => useAuthStore.setState({ authed: false }));
    expect(screen.queryByText('create')).toBeNull();
  });
});
