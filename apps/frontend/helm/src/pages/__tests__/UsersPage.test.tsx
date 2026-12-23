import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HelmetProvider } from 'react-helmet-async';
import { UsersPage } from '../UsersPage';
import { useAuthStore } from '../../state/zustand/authStore';

const alice = {
  id: 'user-1',
  name: 'Alice',
  email: 'alice@example.com',
  age: 28,
  status: 'active' as const,
  loginCount: 5,
};

const replace = vi.fn();
const idle = { mutateAsync: vi.fn(), isPending: false };

vi.mock('../../state/tanstack/useUsersQuery', () => ({
  useUsers: () => ({
    data: { pages: [{ users: [alice], nextPageToken: '', totalSize: 1 }] },
    isLoading: false,
    error: null,
    hasNextPage: false,
  }),
  useUserSearch: () => ({ data: [], isFetching: false }),
  useSimilarUsers: () => ({ data: [] }),
  useCreateUser: () => idle,
  useReplaceUser: () => ({ mutateAsync: replace, isPending: false }),
  useDeleteUser: () => idle,
  useUploadAvatar: () => idle,
  isPendingUser: () => false,
}));
vi.mock('../../features/workflows', () => ({
  useOnboardingWorkflows: () => ({ byUser: new Map() }),
}));
vi.mock('../../features/users/useUserRoles', () => ({
  ROLES: ['admin', 'editor', 'viewer', 'member'],
  useUserRoles: () => ({
    rolesByUser: {},
    setRoles: idle,
    isAdmin: false,
    isLoading: false,
  }),
}));

describe('UsersPage', () => {
  // Reproduces the gap: the page caught the failed save itself, so the modal
  // closed, the typed values were lost and the error showed behind it.
  it('keeps the edit modal open with the error when the save fails', async () => {
    replace.mockRejectedValueOnce(new Error('Email already taken'));
    useAuthStore.setState({ userId: 'admin-9', roles: ['admin'] });
    const ui = userEvent.setup();
    render(
      <HelmetProvider>
        <UsersPage />
      </HelmetProvider>,
    );

    await ui.click(screen.getByRole('button', { name: /^edit$/i }));
    await ui.click(screen.getByRole('button', { name: /save/i }));

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText(/email already taken/i)).toBeInTheDocument();
  });
});
