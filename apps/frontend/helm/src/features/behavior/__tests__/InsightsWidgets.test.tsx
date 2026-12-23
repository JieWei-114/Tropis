import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TopPagesTable } from '../components/InsightsWidgets';

const data = {
  topPages: [{ page: '/users', count: 3 }],
  eventsByName: [],
  dailyUniques: [],
  funnel: [],
  recent: [],
};

describe('insights widgets', () => {
  // Reproduces the gap: a failed query rendered "no page views", so an
  // outage looked like an empty week.
  it('shows the failure and a retry, not the empty state, when the query failed', async () => {
    const onRetry = vi.fn();
    const ui = userEvent.setup();
    render(
      <TopPagesTable
        isLoading={false}
        error={new Error('upstream down')}
        onRetry={onRetry}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/couldn't load/i);
    expect(screen.queryByText(/no page views/i)).toBeNull();
    await ui.click(screen.getByRole('button', { name: /retry/i }));
    expect(onRetry).toHaveBeenCalled();
  });

  it('keeps the last data when only a refetch failed', () => {
    render(
      <TopPagesTable
        data={data}
        isLoading={false}
        error={new Error('upstream down')}
      />,
    );
    expect(screen.getByText('/users')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
