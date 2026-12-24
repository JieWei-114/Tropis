import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import '../../../lib/i18n';
import MetricsExport from '../components/MetricsExport';

const server = vi.hoisted(() => ({
  createMetricsExport: vi.fn(),
  getMetricsExport: vi.fn(),
}));
vi.mock('../../../lib/api', async (original) => ({
  ...(await original<object>()),
  ...server,
}));

const ID = 'a'.repeat(24);
const made = {
  id: ID,
  metric: 'daily_active_users',
  firstDay: '2026-02-01',
  lastDay: '2026-02-28',
  status: 'pending',
  rowCount: 0,
  downloadUrl: null,
  createdBy: 'u1',
  createdAt: '2026-03-01T00:00:00.000Z',
  finishedAt: null,
  expiresAt: '2026-03-08T00:00:00.000Z',
};

const show = (path = '/analytics') =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter initialEntries={[path]}>
        <MetricsExport />
      </MemoryRouter>
    </QueryClientProvider>,
  );
const setDay = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const makeIt = () => screen.getByRole('button', { name: 'Make the file' });

describe('MetricsExport', () => {
  beforeEach(() => vi.resetAllMocks());

  it('asks for the chosen period and offers the file once it is made', async () => {
    // Arrange
    server.createMetricsExport.mockResolvedValue(made);
    server.getMetricsExport.mockResolvedValue({
      ...made,
      status: 'ready',
      rowCount: 28,
      downloadUrl: 'https://files.test/one.csv',
    });
    show();

    // Act
    setDay('From', '2026-02-01');
    setDay('To', '2026-02-28');
    fireEvent.click(makeIt());

    // Assert
    const link = await screen.findByRole('link', { name: 'Download' });
    expect(link.getAttribute('href')).toBe('https://files.test/one.csv');
    expect(server.createMetricsExport).toHaveBeenCalledWith(
      {
        metric: 'daily_active_users',
        firstDay: '2026-02-01',
        lastDay: '2026-02-28',
      },
      expect.any(String),
    );
  });

  it('sends the same key again after an answer that was lost', async () => {
    server.createMetricsExport.mockRejectedValue(new Error('lost'));
    show();

    fireEvent.click(makeIt());
    await screen.findByRole('alert');
    fireEvent.click(makeIt());

    await waitFor(() =>
      expect(server.createMetricsExport).toHaveBeenCalledTimes(2),
    );
    const [first, second] = server.createMetricsExport.mock.calls;
    expect(second[1]).toBe(first[1]);
  });

  it.each([
    ['2026-02-28', '2026-02-01', 'The last day is before the first one.'],
    ['2025-01-01', '2026-02-01', /more than a year/],
  ])('refuses %s to %s before it is sent', (from, to, text) => {
    show();

    setDay('From', from);
    setDay('To', to);

    expect(screen.getByRole('alert').textContent).toMatch(text);
    expect((makeIt() as HTMLButtonElement).disabled).toBe(true);
  });

  it('says so when it failed, and takes an export up again from the URL', async () => {
    server.getMetricsExport.mockResolvedValue({ ...made, status: 'failed' });
    show(`/analytics?export=${ID}`);

    expect((await screen.findByRole('alert')).textContent).toContain(
      'could not be made',
    );
  });
});
