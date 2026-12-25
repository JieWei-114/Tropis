import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import {
  createMockBackend,
  MOCK_PASSWORD,
  type MockBackendOptions,
} from '@tropis/sdk/mock';
import { mayOpen } from '../../app/preload';
import { api } from '../../lib/api';
import { queryClient } from '../../state/tanstack/queryClient';
import { useAuthStore } from '../../state/zustand/authStore';
import { OperationsPage } from '../OperationsPage';

/** The RPCs that were called, by name. */
const calls: string[] = [];

async function open(
  who: string,
  options: MockBackendOptions = {},
  search = '',
) {
  calls.length = 0;
  const backend = createMockBackend({ users: 30, ...options });
  vi.stubGlobal(
    'fetch',
    (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      calls.push(request.url.split('/').at(-1)!);
      return backend.handle(request);
    },
  );
  await api.login(`${who}@example.com`, MOCK_PASSWORD);
  useAuthStore.setState({ restoring: false, authed: true });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/operations${search}`]}>
        <OperationsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

/** The second click of a confirmation, past the time of a double click. */
const confirm = async (
  ui: ReturnType<typeof userEvent.setup>,
  name: string,
) => {
  const button = await screen.findByRole('button', { name });
  await new Promise((resolve) => setTimeout(resolve, 550));
  await ui.click(button);
};

describe('OperationsPage', () => {
  afterEach(() => {
    cleanup();
    queryClient.clear();
    api.session.clearToken();
    vi.unstubAllGlobals();
  });

  it('is offered to operators and admins, and to nobody else', () => {
    expect(mayOpen('/operations', ['ops:list'])).toBe(true);
    expect(mayOpen('/operations', ['audit:list'])).toBe(true);
    expect(mayOpen('/operations', ['analytics:read', 'user:list'])).toBe(false);
  });

  it('shows a tenant admin the audit log, and never asks for failed work', async () => {
    await open('admin');
    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(
      screen.queryByText('Messages that could not be handled'),
    ).not.toBeInTheDocument();
    expect(calls).toContain('ListAuditEntries');
    expect(calls).not.toContain('ListDeadMessages');
    expect(calls).not.toContain('ListDeadJobs');
  });

  it('sends one message again only once it is confirmed', async () => {
    const ui = await open('operator');
    const row = (await screen.findByText('tracking.batch')).closest('li')!;
    expect(row).toHaveTextContent('Body does not match');

    await ui.click(within(row).getByRole('button', { name: 'Send again' }));
    expect(calls).not.toContain('RedriveMessages');
    await confirm(ui, 'Send it again?');

    await waitFor(() =>
      expect(screen.queryByText('tracking.batch')).not.toBeInTheDocument(),
    );
    expect(screen.getAllByText('user.updated')).toHaveLength(2);
    // Its button is gone, and the focus must not be at the top of the page.
    expect(document.body).not.toHaveFocus();
    expect(calls).not.toContain('ListAuditEntries');
  });

  it("sends all that one consumer gave up, and leaves the others'", async () => {
    const ui = await open('operator');
    await ui.click(
      await screen.findByRole('button', { name: 'Send all 3 again' }),
    );
    await confirm(ui, 'Send all 3?');
    await waitFor(() =>
      expect(screen.queryByText('user.updated')).not.toBeInTheDocument(),
    );
    expect(screen.getByText('tracking.batch')).toBeInTheDocument();
  });

  it('says what a broker or a store that is off cannot do, without asking it', async () => {
    await open('owner', { broker: 'kafka', olap: false });
    expect(
      await screen.findByText(/This installation uses Kafka/),
    ).toBeInTheDocument();
    expect(screen.getByText(/switched off in this/)).toBeInTheDocument();
    await screen.findAllByText('send-notification');
    expect(calls).not.toContain('ListDeadMessages');
    expect(calls).not.toContain('ListAuditEntries');
  });

  it('says so when nothing failed', async () => {
    await open('operator', { failures: false });
    expect(
      await screen.findByText(/Every message was handled/),
    ).toBeInTheDocument();
    expect(await screen.findByText(/Every job got done/)).toBeInTheDocument();
  });

  it('filters the audit log by person, and by what a link says', async () => {
    const ui = await open('admin', {}, '?result=error');
    await screen.findByRole('table');
    expect(
      within(screen.getByRole('table')).queryByText('Done'),
    ).not.toBeInTheDocument();

    await ui.type(screen.getByLabelText('Who'), 'editor');
    await ui.click(await screen.findByRole('button', { name: /^Editor/ }));

    expect(
      await screen.findByRole('button', { name: 'Editor — show everyone' }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(screen.getByRole('table')).queryByText('Admin'),
      ).not.toBeInTheDocument(),
    );
  });

  it('explains days that make no sense instead of asking for them', async () => {
    await open('admin', {}, '?from=2026-03-02&to=2026-03-01');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The first day is after the last',
    );
    expect(calls).not.toContain('ListAuditEntries');
  });
});
