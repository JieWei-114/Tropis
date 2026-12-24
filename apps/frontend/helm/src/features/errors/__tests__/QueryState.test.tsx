import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Code, ConnectError } from '@tropis/sdk';
import { QueryPanel } from '../index';

const refetch = vi.fn();
const fetchNextPage = vi.fn();
function show(query: {
  data?: string[];
  error?: unknown;
  isFetchNextPageError?: boolean;
}) {
  render(
    <QueryPanel
      name="test"
      title="Pages"
      query={{
        data: undefined,
        error: null,
        isFetching: false,
        refetch,
        fetchNextPage,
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

  // Reproduces the gap: it said the list on screen was out of date, and its
  // retry read every page again instead of the one that failed.
  it('says a next page failed, and asks for that one again', async () => {
    refetch.mockClear();
    show({
      data: ['/users'],
      error: new Error('upstream down'),
      isFetchNextPageError: true,
    });
    expect(screen.getByRole('status')).toHaveTextContent(/couldn't load more/i);
    await userEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(fetchNextPage).toHaveBeenCalledTimes(1);
    expect(refetch).not.toHaveBeenCalled();
  });

  it('does not offer to retry a refusal', () => {
    show({ error: new ConnectError('no', Code.PermissionDenied) });
    expect(screen.getByRole('status')).toHaveTextContent(/may not see this/i);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows the empty state only for an answer that holds nothing', () => {
    show({ data: [] });
    expect(screen.getByText('nothing yet')).toBeInTheDocument();
  });
});
