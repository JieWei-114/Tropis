import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Toasts } from '../Toasts';

describe('Toasts', () => {
  // Reproduces the gap: every toast was role="alert", so a routine "saved"
  // interrupted a screen reader as loudly as a failure.
  it('interrupts only for errors', () => {
    render(
      <Toasts
        onDismiss={vi.fn()}
        toasts={[
          { id: '1', type: 'success', title: 'User created' },
          { id: '2', type: 'error', title: 'Create failed' },
        ]}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('User created');
    expect(screen.getByRole('alert')).toHaveTextContent('Create failed');
  });

  it('shows a long message whole instead of cutting it off', () => {
    const message = 'x'.repeat(300);
    render(
      <Toasts
        onDismiss={vi.fn()}
        toasts={[{ id: '1', type: 'error', title: 'Failed', message }]}
      />,
    );
    expect(screen.getByText(message)).not.toHaveClass('truncate');
  });
});
