import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { createMockBackend, MOCK_PASSWORD } from '@tropis/sdk/mock';
import { api } from '../../lib/api';
import { opsKeys } from '../../features/ops/api/keys';
import { queryClient } from '../../state/tanstack/queryClient';
import { useAuthStore } from '../../state/zustand/authStore';
import { AnalyticsPage } from '../AnalyticsPage';

const stack = (warehouse: string) => ({
  role: 'all',
  status: 'ok',
  capabilities: [
    {
      name: 'warehouse',
      adapter: warehouse,
      status: warehouse === 'disabled' ? 'disabled' : 'up',
      required: false,
    },
  ],
});

describe('AnalyticsPage', () => {
  beforeEach(async () => {
    const backend = createMockBackend({ users: 3 });
    vi.stubGlobal(
      'fetch',
      (input: string | URL | Request, init?: RequestInit) =>
        backend.handle(new Request(input, init)),
    );
    await api.login('admin@example.com', MOCK_PASSWORD);
    useAuthStore.setState({ restoring: false, authed: true });
  });
  afterEach(() => {
    cleanup();
    queryClient.clear();
    api.session.clearToken();
    vi.unstubAllGlobals();
  });

  const show = (warehouse: string) => {
    queryClient.setQueryDefaults(opsKeys.stack(), { staleTime: Infinity });
    queryClient.setQueryData(opsKeys.stack(), stack(warehouse));
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <AnalyticsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  };

  // Reproduces the bug: the form was there with the data platform switched off,
  // and said so only after it had been filled in and sent.
  it('offers no export where the data platform is switched off', async () => {
    show('disabled');

    expect(await screen.findByText(/^Not available here/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Make the file' })).toBeNull();
  });

  it('offers it where the data platform is on', async () => {
    show('trino');

    expect(
      await screen.findByRole('button', { name: 'Make the file' }),
    ).toBeInTheDocument();
  });
});
