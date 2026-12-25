import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { createMockBackend, MOCK_PASSWORD } from '@tropis/sdk/mock';
import { api } from '../../lib/api';
import { queryClient } from '../../state/tanstack/queryClient';
import { useAuthStore } from '../../state/zustand/authStore';
import { pages } from '../preload';
import { routes } from '../routes';
import { ThemeProvider } from '../ThemeProvider';

// The whole console, against the backend that runs in the page.
vi.mock('../../lib/realtime', async (original) => ({
  ...(await original<object>()),
  presence: { subscribe: () => () => undefined },
}));

const asked: string[] = [];

function open(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return { router, ui: userEvent.setup() };
}

async function signIn(ui: ReturnType<typeof userEvent.setup>, email: string) {
  await ui.type(await screen.findByTestId('login-email'), email);
  await ui.type(screen.getByTestId('login-password'), MOCK_PASSWORD);
  await ui.click(screen.getAllByRole('button', { name: 'Sign in' }).at(-1)!);
}

describe('routes', () => {
  // The first import of a page compiles it, which on a busy machine takes
  // longer than any of these tests waits.
  beforeAll(async () => {
    await Promise.all([
      import('../Shell'),
      import('../../features/auth'),
      ...Object.values(pages).map((load) => load()),
    ]);
  }, 60_000);

  beforeEach(() => {
    asked.length = 0;
    const backend = createMockBackend({ users: 30 });
    vi.stubGlobal(
      'fetch',
      (input: string | URL | Request, init?: RequestInit) => {
        const request = new Request(input, init);
        asked.push(new URL(request.url).pathname);
        return backend.handle(request);
      },
    );
    useAuthStore.setState({ restoring: true, authed: false });
  });
  afterEach(() => {
    cleanup();
    api.session.clearToken();
    vi.unstubAllGlobals();
  });

  it('asks a visitor to sign in, then shows the page they asked for', async () => {
    const { router, ui } = open('/users?q=admin');

    await signIn(ui, 'admin@example.com');

    expect(
      await screen.findByRole(
        'row',
        { name: /admin@example.com/ },
        { timeout: 5_000 },
      ),
    ).toBeInTheDocument();
    expect(router.state.location.search).toBe('?q=admin');
    expect(
      await screen.findByRole('button', { name: 'Add user' }),
    ).toBeInTheDocument();
  });

  // Reproduces the gap: after somebody else signed in in another tab, the
  // open form and the data on screen stayed those of the one before.
  it('starts anew when the session becomes somebody else’s', async () => {
    const { ui } = open('/users');
    await signIn(ui, 'admin@example.com');
    await ui.click(
      await screen.findByRole(
        'button',
        { name: 'Add user' },
        { timeout: 5_000 },
      ),
    );
    expect(await screen.findByRole('dialog')).toBeInTheDocument();

    const { accessToken } = await api.rest.login(
      'viewer@example.com',
      MOCK_PASSWORD,
    );
    act(() => api.session.setToken(accessToken));

    await vi.waitFor(() =>
      expect(queryClient.getQueryData(['me'])).toMatchObject({
        roles: ['viewer'],
      }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add user' })).toBeNull();
  });

  it('shows a control only to someone whose roles grant it', async () => {
    const { ui } = open('/analytics');

    await signIn(ui, 'viewer@example.com');

    expect(
      await screen.findByText(/^Events by kind/, {}, { timeout: 5_000 }),
    ).toBeInTheDocument();
    expect(queryClient.getQueryData(['me'])).toMatchObject({
      roles: ['viewer'],
    });
    expect(screen.queryByLabelText('In the name of user')).toBeNull();
  });

  // Reproduces the gap: a member started on a page of refusals, each with a
  // Retry that could not help, and a menu full of more of them.
  it('starts a member where there is something for them', async () => {
    const { router, ui } = open('/');
    await signIn(ui, 'member@example.com');
    await vi.waitFor(() =>
      expect(router.state.location.pathname).toBe('/stack'),
    );
    const links = await screen.findAllByRole('link', { name: 'System' });
    expect(links).not.toHaveLength(0);
    expect(screen.queryByRole('link', { name: 'Users' })).toBeNull();

    await router.navigate('/users');
    expect(
      await screen.findByRole('heading', { name: /not open to your account/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('reads a page ahead when its link is pointed at, and once', async () => {
    const list = '/tropis.user.admin.v1.UserAdminService/ListUsers';
    const { ui } = open('/stack');
    await signIn(ui, 'admin@example.com');
    const [link] = await screen.findAllByRole('link', { name: 'Users' });
    expect(asked).not.toContain(list);

    await ui.hover(link);
    await vi.waitFor(() => expect(asked).toContain(list));
    await ui.click(link);

    const table = await screen.findByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(21);
    expect(asked.filter((path) => path === list)).toHaveLength(1);
  });

  it('filters the events by what the URL says, and by what is chosen', async () => {
    const { router, ui } = open('/events?type=error');
    await signIn(ui, 'viewer@example.com');

    const table = await screen.findByRole('table', { name: 'Events' });
    const types = () =>
      within(table)
        .getAllByRole('row')
        .slice(1)
        .map((row) => within(row).getAllByRole('cell')[0].textContent);
    expect(types().length).toBeGreaterThan(5);
    expect(new Set(types())).toEqual(new Set(['Error']));

    await ui.type(screen.getByLabelText('User ID'), 'nobody{Enter}');
    expect(
      await screen.findByText('No events match.', {}, { timeout: 5_000 }),
    ).toBeInTheDocument();
    expect(router.state.location.search).toBe('?type=error&user=nobody');
  });

  // Reproduces the gap: the list asked for its next page again as soon as it
  // had failed, dozens of times a second.
  it('asks for a failed page of events again only when told to', async () => {
    const answer = globalThis.fetch;
    let down = false;
    let tries = 0;
    vi.stubGlobal('fetch', (input: Request, init?: RequestInit) => {
      const next = down && new Request(input, init).url.endsWith('/ListEvents');
      if (!next) return answer(input, init);
      tries += 1;
      return Promise.resolve(new Response('{}', { status: 400 }));
    });
    const { ui } = open('/events');
    await signIn(ui, 'viewer@example.com');
    const table = await screen.findByRole('table', { name: 'Events' });

    down = true;
    Object.defineProperty(table, 'scrollTop', { value: 1e6, writable: true });
    fireEvent.scroll(table);

    expect(await screen.findByText(/couldn't load more/i)).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(tries).toBe(1);
  });

  // jsdom has no WebGL, as some browsers do not.
  it('shows the similarity map as a table where it cannot be drawn', async () => {
    const { router, ui } = open('/users?map=open');
    await signIn(ui, 'admin@example.com');

    const people = await screen.findByRole(
      'table',
      { name: 'Who is like whom' },
      { timeout: 5_000 },
    );
    const [first] = within(people).getAllByRole('button', { name: /Similar/ });
    await ui.click(first);

    expect(router.state.location.search).toContain('similar=');
  });

  it('sends an address it does not know to the start', async () => {
    const { router, ui } = open('/no-such-page');
    await signIn(ui, 'admin@example.com');
    await vi.waitFor(() =>
      expect(router.state.location.pathname).toBe('/analytics'),
    );
  });
});
