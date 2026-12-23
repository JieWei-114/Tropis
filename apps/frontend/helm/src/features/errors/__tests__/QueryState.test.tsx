import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryPanel } from '../index';

const refetch = vi.fn();
function show(query: { data?: string[]; error?: unknown }) {
  render(
    <QueryPanel
      name="test"
      title="Pages"
      query={{
        data: undefined,
        error: null,
        isFetching: false,
        refetch,
        ...query,
      }}
      isEmpty={(rows) => rows.length === 0}
      empty="nothing yet"
    >
      {(rows) => <p>{rows.join()}</p>}
    </QueryPanel>,
  );
}

describe('QueryPanel', () => {
  it('says it is loading until the first answer', () => {
    show({});
    expect(screen.getByRole('status')).toHaveTextContent(/loading/i);
    expect(screen.queryByText('nothing yet')).toBeNull();
  });

  // Reproduces the gap: a failed query rendered the empty state, so an
  // outage looked like an empty week.
  it('shows the failure and a retry, not the empty state', async () => {
    show({ error: new Error('upstream down') });
    expect(screen.getByRole('alert')).toHaveTextContent(/couldn't load/i);
    expect(screen.queryByText('nothing yet')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('keeps the last data when a refetch failed, and says so', () => {
    show({ data: ['/users'], error: new Error('upstream down') });
    expect(screen.getByText('/users')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/couldn't refresh/i);
  });

  it('shows the empty state only for an answer that holds nothing', () => {
    show({ data: [] });
    expect(screen.getByText('nothing yet')).toBeInTheDocument();
  });
});
