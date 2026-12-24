import { describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EventExplorer } from '../components/EventExplorer';

describe('EventExplorer', () => {
  it('opens an event in full, which its row has no room for', async () => {
    // Arrange
    const page = '/pricing/' + 'long/'.repeat(40);
    render(
      <EventExplorer
        done
        events={[
          {
            eventId: 'event-1',
            eventType: 'page_view',
            userId: 'user-7',
            metadata: { page },
            timestamp: 0,
          },
        ]}
      />,
    );

    // Act
    const row = screen.getByRole('button', { name: /user-7/ });
    await userEvent.click(row);

    // Assert
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText(new RegExp(page))).toBeInTheDocument();
    expect(dialog.getByText('event-1')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // A keyboard goes on from the row, not from the top of the page.
    await waitFor(() => expect(row).toHaveFocus());
  });
});
