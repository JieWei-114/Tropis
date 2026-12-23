import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter, useLocation } from 'react-router';
import { UsersPage } from '../UsersPage';
import { useAuthStore } from '../../state/zustand/authStore';

const alice = {
  id: 'user-1',
  name: 'Alice',
  email: 'alice@example.com',
  age: 28,
  status: 'active' as const,
  loginCount: 5,
  roles: ['member'],
};

const replace = vi.fn();
const answer = (data: unknown, error: unknown = null) => ({
  data,
  error,
  isFetching: false,
  refetch: vi.fn(),
});
const search = vi.fn<(q: string) => ReturnType<typeof answer>>(() =>
  answer([]),
);
const similar = vi.fn<(id: string | null) => ReturnType<typeof answer>>(() =>
  answer([]),
);
const idle = { mutateAsync: vi.fn(), isPending: false };

vi.mock('../../state/tanstack/useUsersQuery', () => ({
  useUsers: () => ({
    ...answer({
      pages: [{ users: [alice], nextPageToken: '', totalSize: 1 }],
    }),
    hasNextPage: false,
  }),
  useUserSearch: (q: string) => search(q),
  useSimilarUsers: (id: string | null) => similar(id),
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
    setRoles: idle,
    isAdmin: false,
  }),
}));

function Url() {
  return <output data-testid="url">{useLocation().search}</output>;
}
function open(path = '/users') {
  render(
    <HelmetProvider>
      <MemoryRouter initialEntries={[path]}>
        <UsersPage />
        <Url />
      </MemoryRouter>
    </HelmetProvider>,
  );
  return userEvent.setup();
}
const url = () => screen.getByTestId('url').textContent;

describe('UsersPage', () => {
  afterEach(() => {
    search.mockReset().mockImplementation(() => answer([]));
  });

  // Reproduces the gap: the page caught the failed save itself, so the modal
  // closed, the typed values were lost and the error showed behind it.
  it('keeps the edit modal open with the error when the save fails', async () => {
    replace.mockRejectedValueOnce(new Error('Email already taken'));
    useAuthStore.setState({ userId: 'admin-9' });
    const ui = open();

    await ui.click(screen.getByRole('button', { name: /^edit$/i }));
    await ui.click(screen.getByRole('button', { name: /save/i }));

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText(/email already taken/i)).toBeInTheDocument();
  });

  // Reproduces the gap: a reload, or a link sent to someone, lost the search.
  it('takes the search from the URL and puts what is typed there', async () => {
    const ui = open('/users?q=bob');
    const box = screen.getByRole('textbox', { name: /search/i });
    expect(box).toHaveValue('bob');
    expect(search).toHaveBeenLastCalledWith('bob');

    await ui.clear(box);
    await ui.type(box, 'ann');
    await vi.waitFor(() => expect(url()).toBe('?q=ann'));
    expect(search).toHaveBeenLastCalledWith('ann');
    await ui.clear(box);
    expect(url()).toBe('');
  });

  it('links to the neighbours of a user', async () => {
    const ui = open('/users?q=ali');
    search.mockImplementation(() => answer([alice]));
    await ui.type(screen.getByRole('textbox', { name: /search/i }), 'c');
    await ui.click(await screen.findByRole('button', { name: /similar/i }));
    expect(url()).toBe('?similar=user-1');
    expect(similar).toHaveBeenLastCalledWith('user-1');
  });

  // Reproduces the gap: a search that failed showed "no users found".
  it('says a search failed instead of finding nobody', () => {
    search.mockImplementation(() =>
      answer(undefined, new Error('search is down')),
    );
    open('/users?q=bob');
    expect(screen.getByRole('alert')).toHaveTextContent(/couldn't load/i);
    expect(screen.queryByText(/no users found/i)).toBeNull();
  });
});
