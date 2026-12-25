import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
  createdAt: null,
  updatedAt: null,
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
const chain = vi.fn<(id: string) => ReturnType<typeof answer>>();
const invited = vi.fn<(id: string) => object>();
const can = vi.fn<(permission: string) => boolean>(() => false);
const similarOff = vi.fn(() => false);
const idle = { mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false };

vi.mock('../../features/users/api/queries', () => ({
  useUsers: () => ({
    ...answer({
      pages: [{ users: [alice], nextPageToken: '', totalSize: 1 }],
    }),
    hasNextPage: false,
  }),
  useAvatar: () => ({ data: null }),
  useUserPoints: () => ({ data: undefined, error: null }),
  useUserSearch: (q: string) => search(q),
  useSimilarUsers: (id: string | null) => similar(id),
  useInvitationChain: (id: string) => chain(id),
  useInvited: (id: string) => invited(id),
}));
vi.mock('../../features/users/api/mutations', () => ({
  useCreateUser: () => idle,
  useReplaceUser: () => ({ mutateAsync: replace, isPending: false }),
  useDeleteUser: () => idle,
  useUploadAvatar: () => idle,
  useSetUserRoles: () => idle,
  isPendingUser: () => false,
}));
vi.mock('../../features/onboarding', () => ({
  useOnboarding: () => ({ byUser: new Map() }),
}));
vi.mock('../../state/tanstack/usePermissions', () => ({
  useCan: (permission: string) => can(permission),
  useSwitchedOff: () => similarOff(),
}));

function Url() {
  return <output data-testid="url">{useLocation().search}</output>;
}
function open(path = '/users') {
  render(
    <MemoryRouter initialEntries={[path]}>
      <UsersPage />
      <Url />
    </MemoryRouter>,
  );
  return userEvent.setup();
}
/** The router moves in a transition, which a busy machine finishes later. */
const urlIs = (search: string) =>
  vi.waitFor(() => expect(screen.getByTestId('url').textContent).toBe(search));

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

  it('offers similar people and their map only while that is switched on', () => {
    open('/users?map=open');
    expect(screen.getByRole('button', { name: /similar/i })).toBeVisible();
    cleanup();

    similarOff.mockReturnValue(true);
    open('/users?map=open');
    similarOff.mockReturnValue(false);

    expect(screen.getByRole('button', { name: /^edit$/i })).toBeVisible();
    expect(screen.queryByRole('button', { name: /similar|map/i })).toBeNull();
  });

  // Reproduces the gap: a reload, or a link sent to someone, lost the search.
  it('takes the search from the URL and puts what is typed there', async () => {
    const ui = open('/users?q=bob');
    const box = screen.getByRole('searchbox', { name: /search/i });
    expect(box).toHaveValue('bob');
    expect(search).toHaveBeenLastCalledWith('bob');

    await ui.clear(box);
    await ui.type(box, 'ann');
    await urlIs('?q=ann');
    expect(search).toHaveBeenLastCalledWith('ann');
    await ui.clear(box);
    await urlIs('');
  });

  // Reproduces the gap: with every pause in the typing the table gave way to
  // grey blocks, and came back.
  it('keeps the people on screen until a search has its answer', () => {
    search.mockImplementation(() => ({
      ...answer(undefined),
      isFetching: true,
    }));
    open('/users?q=bob');
    expect(screen.getByRole('row', { name: /Alice/ })).toBeInTheDocument();
  });

  it('links to the neighbours of a user', async () => {
    const ui = open('/users?q=ali');
    search.mockImplementation(() => answer([alice]));
    await ui.type(screen.getByRole('searchbox', { name: /search/i }), 'c');
    await ui.click(await screen.findByRole('button', { name: 'Similar' }));
    await urlIs('?similar=user-1');
    expect(similar).toHaveBeenLastCalledWith('user-1');
  });

  // Reproduces the gap: a search that failed showed "no users found".
  it('says a search failed instead of finding nobody', () => {
    search.mockImplementation(() =>
      answer(undefined, new Error('search is down')),
    );
    open('/users?q=bob');
    expect(screen.getByRole('alert')).toHaveTextContent(/couldn't load/i);
    expect(screen.queryByText(/nobody matches/i)).toBeNull();
  });
});

describe('who invited whom', () => {
  const person = (userId: string, name: string) => ({
    userId,
    name,
    removed: name === '',
  });
  const people = {
    ada: person('ada', 'Ada'),
    gone: person('gone', ''),
    bob: person('bob', 'Bob'),
    'user-1': person('user-1', 'Alice'),
  };
  const CHAINS: Record<string, (typeof people)[keyof typeof people][]> = {
    'user-1': [people.bob, people.gone, people.ada],
    bob: [people.gone, people.ada],
    ada: [],
  };

  beforeEach(() => {
    useAuthStore.setState({ userId: 'ada' });
    can.mockImplementation((permission) => permission === 'membership:read');
    chain.mockImplementation((id) =>
      answer({
        available: true,
        member: people[id as keyof typeof people],
        inviters: CHAINS[id],
        more: false,
      }),
    );
    invited.mockImplementation((id) => ({
      ...answer({
        pages: [{ members: id === 'bob' ? [people['user-1']] : [] }],
      }),
      hasNextPage: false,
    }));
  });
  afterEach(() => can.mockReset().mockImplementation(() => false));

  it('shows a person of the table below everybody before them', async () => {
    const ui = open();
    await ui.click(screen.getByRole('button', { name: 'Invitations' }));

    await urlIs('?invitations=user-1');
    const rows = within(await screen.findByRole('list')).getAllByRole(
      'listitem',
    );
    expect(rows.map((row) => row.textContent)).toEqual([
      'AAdaYouNo invitation on record',
      '–Deleted account',
      'BBob',
      'AAlice',
    ]);
    expect(rows[3]).toHaveAttribute('aria-current', 'true');
    expect(within(rows[1]).queryByRole('button')).toBeNull();
    expect(screen.getByText('Nobody yet.')).toBeInTheDocument();
  });

  it('goes on from a name, and takes the keyboard there', async () => {
    const ui = open('/users?invitations=user-1');
    await ui.click(await screen.findByRole('button', { name: 'Bob' }));

    await urlIs('?invitations=bob');
    expect(
      screen.getByRole('heading', { name: 'Invited by Bob' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Alice' })).toBeInTheDocument();
    await vi.waitFor(() =>
      expect(document.activeElement).toHaveTextContent('Bob'),
    );
  });

  it('starts with whoever is signed in, and closes', async () => {
    const ui = open();
    await ui.click(screen.getByRole('button', { name: 'Who invited whom' }));
    await urlIs('?invitations=ada');
    await ui.click(screen.getByRole('button', { name: 'Hide invitations' }));
    await urlIs('');
  });

  it('says it is switched off, which is not a failure', async () => {
    chain.mockImplementation(() =>
      answer({ available: false, member: null, inviters: [], more: false }),
    );
    open('/users?invitations=ada');
    expect(await screen.findByText(/not switched on/i)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('is not offered to who may not see it, nor by a link', () => {
    can.mockImplementation(() => false);
    open('/users?invitations=ada');
    expect(screen.queryByText('Who invited whom')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Invitations' })).toBeNull();
  });
});
