import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { createMockBackend, MOCK_PASSWORD } from '@tropis/sdk/mock';
import { api } from '../../lib/api';
import { queryClient } from '../../state/tanstack/queryClient';
import { useAuthStore } from '../../state/zustand/authStore';
import { PointsPage } from '../PointsPage';

/** The key each GrantPoints was sent with, and whether an answer gets lost. */
const grantKeys: (string | undefined)[] = [];
const UUID = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/;
let answerLost = false;

describe('PointsPage', () => {
  beforeEach(async () => {
    grantKeys.length = 0;
    const backend = createMockBackend({ users: 10 });
    vi.stubGlobal(
      'fetch',
      async (input: string | URL | Request, init?: RequestInit) => {
        const request = new Request(input, init);
        if (request.url.endsWith('/GrantPoints')) {
          // The request is protobuf, in which a string is plain bytes.
          grantKeys.push(UUID.exec(await request.clone().text())?.[0]);
          if (answerLost) {
            answerLost = false;
            throw new TypeError('Failed to fetch');
          }
        }
        return backend.handle(request);
      },
    );
    await api.login('admin@example.com', MOCK_PASSWORD);
    useAuthStore.setState({ restoring: false, authed: true });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <PointsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  afterEach(() => {
    cleanup();
    queryClient.clear();
    api.session.clearToken();
    vi.unstubAllGlobals();
  });

  const choose = async () => {
    const ui = userEvent.setup();
    await ui.click(await screen.findByRole('button', { name: /^Viewer/ }));
    expect(await screen.findByText('460')).toBeInTheDocument();
    await screen.findByText('Welcome gift');
    return ui;
  };

  it('takes no more than there is, and undoes an entry', async () => {
    const ui = await choose();
    await ui.click(await screen.findByRole('button', { name: 'Take points' }));
    await ui.type(screen.getByLabelText('How many'), '461');
    await ui.click(screen.getByRole('button', { name: 'Take' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'They have only 460',
    );
    await ui.click(screen.getByRole('button', { name: 'Cancel' }));

    const voucher = screen.getByText('Coffee voucher').closest('li')!;
    await ui.click(within(voucher).getByRole('button', { name: 'Undo' }));
    // Past the time in which a second click is the first one's double.
    await new Promise((resolve) => setTimeout(resolve, 550));
    await ui.click(within(voucher).getByRole('button', { name: 'Undo it?' }));

    expect(await screen.findByText('Undo of no. 2')).toBeInTheDocument();
    expect(screen.getByText('580')).toBeInTheDocument();
    expect(within(voucher).queryByRole('button')).toBeNull();
    // Its button is gone, and the focus must not be with it.
    expect(voucher).toHaveFocus();
  });

  // With a key per click, the retry gave the points a second time.
  it('sends a retry as the same request', async () => {
    const ui = await choose();
    answerLost = true;
    await ui.click(await screen.findByRole('button', { name: 'Give points' }));
    await ui.type(screen.getByLabelText('How many'), '40');
    await ui.click(screen.getByRole('button', { name: 'Give' }));
    await screen.findByRole('alert');
    await ui.click(screen.getByRole('button', { name: 'Give' }));

    expect(await screen.findByText('500')).toBeInTheDocument();
    expect(grantKeys).toEqual([expect.stringMatching(UUID), grantKeys[0]]);
  });

  // With the key of the first try, the server answered with the entry it had
  // already made: "Saved", for an amount nobody had asked for any more.
  it('sends a changed amount as a request of its own', async () => {
    const ui = await choose();
    answerLost = true;
    await ui.click(await screen.findByRole('button', { name: 'Give points' }));
    await ui.type(screen.getByLabelText('How many'), '40');
    await ui.click(screen.getByRole('button', { name: 'Give' }));
    await screen.findByRole('alert');
    await ui.type(screen.getByLabelText('How many'), '0');
    await ui.click(screen.getByRole('button', { name: 'Give' }));

    await vi.waitFor(() => expect(grantKeys).toHaveLength(2));
    expect(grantKeys[1]).toMatch(UUID);
    expect(grantKeys[1]).not.toBe(grantKeys[0]);
  });
});
